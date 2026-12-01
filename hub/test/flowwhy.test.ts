// Workflow › Agents: the cause the hub gives for a flow agent with no answer (hub/src/flowwhy.ts), one case per cause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { flowWhy } from '../src/flowwhy.ts';
import { BRIDGE_FLOW_SINCE } from '../../protocol/plugin.ts';
import type { FlowVersion } from '../../protocol/frames.ts';

const space = (extra: any = {}) => ({ id: 's', name: 's', about: '', members: [], trusted: [], agents: ['kevin'], defaultAgent: 'kevin', driver: 'board',
  github: { owner: 'acme', project: 1, repos: [] }, ...extra }) as any;
function setup(plugin: any, opts: { live?: boolean; pilot?: string } = {}) {
  const ms = memStore();
  ms.instances.mac = { id: 'mac', spaces: ['s'], agents: ['kevin'], ...(plugin ? { plugin: { at: 1, ...plugin } } : {}) };
  if (opts.live !== false) ms.subs.s = [{ connId: 'c1', kind: 'instance', principal: 'mac' }];
  if (opts.pilot) ms.flowPilots['s|kevin'] = { agent: 'kevin', state: opts.pilot, by: 'blair', at: 1 };
  return ms.store;
}
const version = (agents: { name: string; roles: string[] }[]) => ({ version: 1, by: 'b', at: 1, sha: 'a'.repeat(64), def: {} as any, team: { agents } }) as unknown as FlowVersion;
const why = (store: any, v: FlowVersion | null = null, s = space()) => flowWhy({ store }, s, v);

test('flowWhy: plugin older than flow_auto, with the version it reported', async () => {
  assert.deepEqual(await why(setup({ version: '0.3.98', noUns: ['kevin'] })), [{ agent: 'kevin', cause: 'old_plugin', version: '0.3.98' }]);
});
test('flowWhy: never reported a plugin = offline; an ACP bridge runs no flow', async () => {
  assert.deepEqual(await why(setup(null, { live: false })), [{ agent: 'kevin', cause: 'offline' }]);
  assert.deepEqual(await why(setup({ version: '0.3.58', kind: 'acp' })), [{ agent: 'kevin', cause: 'acp', version: '0.3.58' }]);
});
test('flowWhy: an ACP bridge with the flow host (BRIDGE_FLOW_SINCE) is judged like a plugin, never against FLOW_AUTO_SINCE', async () => {
  assert.deepEqual(await why(setup({ version: BRIDGE_FLOW_SINCE, kind: 'acp', noUns: ['kevin'] })), []);
  assert.deepEqual(await why(setup({ version: BRIDGE_FLOW_SINCE, kind: 'acp' })), [{ agent: 'kevin', cause: 'unstrikeable' }]);
  assert.deepEqual(await why(setup({ version: '0.3.61', kind: 'acp', noUns: ['kevin'] })), [{ agent: 'kevin', cause: 'acp', version: '0.3.61' }]);
});
test('flowWhy: unstrikeable state on its machine (no noUns), or a pending link = not piloted', async () => {
  assert.deepEqual(await why(setup({ version: '0.3.100' })), [{ agent: 'kevin', cause: 'unstrikeable' }]);
  assert.deepEqual(await why(setup({ version: '0.3.100' }, { pilot: 'pending' })), [{ agent: 'kevin', cause: 'unstrikeable' }]);
});
test('flowWhy: piloted by default but no connection now = offline; connected = no cause', async () => {
  assert.deepEqual(await why(setup({ version: '0.3.99', noUns: ['kevin'] }, { live: false })), [{ agent: 'kevin', cause: 'offline' }]);
  assert.deepEqual(await why(setup({ version: '0.3.99', noUns: ['kevin'] })), []);
  assert.deepEqual(await why(setup({ version: '0.3.100' }, { pilot: 'piloted' })), [], 'switched by link');
});
test('flowWhy: a saved version whose team gives it no role = not_team (piloted agents only); in the team = the other causes', async () => {
  const st = setup({ version: '0.3.100', noUns: ['kevin'] });
  assert.deepEqual(await why(st, version([{ name: 'kevin', roles: [] }])), [{ agent: 'kevin', cause: 'not_team' }]);
  assert.deepEqual(await why(st, version([{ name: 'kevin', roles: ['dev'] }])), []);
  assert.deepEqual(await why(setup({ version: '0.3.100' }), version([])), [], 'not piloted and not in the team: not a flow agent');
  assert.deepEqual(await why(setup({ version: '0.3.90', noUns: ['kevin'] }), version([{ name: 'kevin', roles: ['dev'] }])), [{ agent: 'kevin', cause: 'old_plugin', version: '0.3.90' }]);
});
test('flowWhy: nothing for a space the board does not drive', async () => {
  assert.deepEqual(await why(setup({ version: '0.3.90' }), null, space({ driver: 'humans' })), []);
});
test('flowWhy: a permission its ACP bridge refused (paused flow.state with perm) wins, with what and the config line', async () => {
  const st = setup({ version: '0.3.62', kind: 'acp', noUns: ['kevin'] });
  const perm = { at: 5, ref: 'acme/app#8', what: 'git push', fix: 'add "Bash(git push *)" to permissions.allow in ~/.claude/settings.json' };
  const live = { agent: 'kevin', at: 1, paused: { by: 'human', reason: 'refused permission: git push', since: 5 }, current: null,
    usage: { task: { day: 0, month: 0 }, discussion: { day: 0, month: 0 } }, caps: { day: null, month: null }, alerts: [], perm };
  await st.putFlowState('s', live as any);
  assert.deepEqual(await why(st), [{ agent: 'kevin', cause: 'permission', what: 'git push', fix: perm.fix }]);
  await st.putFlowState('s', { ...live, paused: null } as any);
  assert.deepEqual(await why(st), [], 'resumed: the perm of an old report no longer counts (0.3.62 runs the flow)');
});
