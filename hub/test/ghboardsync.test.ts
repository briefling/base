// Flow columns written to a GitHub Project's Status options at save (hub/src/ghboardsync.ts, job `ghboardsync`), against
// a fake Project that behaves as the sandbox spike showed: an option sent with its id keeps its items, one without an id
// is new, an option left out (or sent without its id) loses every item's value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { githubBoardSync, ghCode, statusOptions } from '../src/ghboardsync.ts';
import { lastBoardWrite } from '../src/glboardsync.ts';
import { NOT_INSTALLED, type StatusOption } from '../src/forge.ts';
import { FLOW_TEMPLATES } from '../../protocol/flow-templates.ts';
import { EMPTY_TEAM } from '../../protocol/flowteam.ts';

const NOW = Date.parse('2026-11-23T14:00:00Z');
const BLAIR = { kind: 'human' as const, id: 'blair' };
const GH = { owner: 'acme', project: 4, repos: ['acme/app'] };

function fakeProject(names: string[], items: Record<string, string>) {
  let n = 0;
  let options: StatusOption[] = names.map(name => ({ id: `o${++n}`, name, color: 'GREEN', description: '' }));
  // item -> option id (the value GitHub stores)
  const value = new Map(Object.entries(items).map(([i, col]) => [i, options.find(o => o.name === col)!.id!]));
  const sets: StatusOption[][] = [];
  let fail: Error | null = null;
  const forge = {
    statusField: async (owner: string, number: number) => { assert.deepEqual([owner, number], [GH.owner, GH.project]); if (fail) throw fail; return { field: 'F1', options: options.map(o => ({ ...o })) }; },
    setStatusOptions: async (_o: string, field: string, next: StatusOption[]) => {
      assert.equal(field, 'F1');
      sets.push(structuredClone(next));
      const kept = new Set(next.filter(o => o.id).map(o => o.id));
      for (const [i, id] of value) if (!kept.has(id)) value.delete(i);
      options = next.map(o => o.id ? { ...o } : { ...o, id: `o${++n}` });
      return options;
    },
    project: async () => { throw new Error('not polled here') },
  };
  const statusOf = (i: string) => options.find(o => o.id === value.get(i))?.name ?? null;
  return { forge, sets, statusOf, names: () => options.map(o => o.name), setFail: (e: Error | null) => { fail = e } };
}

function world(names: string[], items: Record<string, string> = {}) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair'], trusted: ['blair'], defaultAgent: 'gideon', agents: ['gideon'],
    names: { blair: 'Blair' }, version: 1, github: GH, repos: GH.repos, driver: 'board' } as any;
  ms.admins.add('blair');
  const gh = fakeProject(names, items);
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, fr: any) => { sent.push({ to: c, f: fr }); return true } }, now: () => NOW, newId: () => 'id1',
    queueGithub: async (j: any) => { jobs.push(j) }, forge: gh.forge } as unknown as Deps & { forge: any };
  const send = async (c: string, frame: object) => { sent.length = 0; await handle(deps, c, BLAIR, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === c).map(s => s.f); };
  const run = (version: number) => githubBoardSync(deps, { kind: 'ghboardsync', id: `civic:${version}`, space: 'civic', version, by: 'blair', conn: 'c-blair', client_id: 's' });
  return { ms, deps, gh, send, jobs, sent, run };
}

const flow = (cols: Record<string, string>) => {
  const def = structuredClone(FLOW_TEMPLATES.dev);
  def.states = def.states.map(s => cols[s.key] ? { ...s, column: cols[s.key] } : s);
  return def;
};
const cols = (def: ReturnType<typeof flow>) => def.states.map(s => s.column);
const saved = (version: number, def: ReturnType<typeof flow>) => ({ version, by: 'blair', at: NOW, sha: 'x', def, team: structuredClone(EMPTY_TEAM) } as any);

test('save on a GitHub Project: job queued; missing columns added as options, flow order, every option sent with its id (items keep their Status); a second run writes nothing', async () => {
  const { ms, gh, send, jobs, run, sent } = world(['Done', 'Ready', 'Backlog', 'Icebox'], { a: 'Ready', b: 'Done', c: 'Icebox' });
  const def = flow({});
  const r = await send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def });
  assert.equal(r[0].type, 'flowcfg.saved');
  assert.deepEqual(jobs.map(j => [j.kind, j.id, j.version]), [['ghboardsync', 'civic:1', 1]]);
  assert.equal(gh.sets.length, 0, 'nothing written by the WebSocket Lambda');
  assert.equal(await run(1), 'done');
  const w = sent.find(s => s.f.type === 'flowcfg.boardWritten')!.f.write;
  assert.deepEqual(w.projects[0].created, cols(def).filter(c => !['Done', 'Ready', 'Backlog'].includes(c)));
  assert.equal(w.projects[0].moved, true);
  assert.equal(w.projects[0].path, 'acme #4');
  assert.deepEqual(gh.names(), [...cols(def), 'Icebox'], 'flow order, the orphan kept after');
  assert.ok(gh.sets[0].filter(o => ['Done', 'Ready', 'Backlog', 'Icebox'].includes(o.name)).every(o => o.id), 'existing options keep their id');
  assert.deepEqual(['a', 'b', 'c'].map(gh.statusOf), ['Ready', 'Done', 'Icebox'], 'items keep their value');
  assert.deepEqual(await lastBoardWrite({ store: ms.store }, 'civic'), w);
  assert.equal(await run(1), 'duplicate', 'claimed per version');
  ms.flowcfg.civic.push(saved(2, def));
  assert.equal(await run(2), 'done');
  assert.equal(gh.sets.length, 1, 'idempotent: already matching, nothing sent');
});

test('rename: a column changed since the previous version renames its option in place (same id, the items follow), case-insensitive', async () => {
  const base = flow({});
  const { ms, gh, run, send } = world(cols(base).map(c => c === 'Ready' ? 'READY' : c), { a: 'READY', b: 'Backlog' });
  ms.flowcfg.civic = [saved(1, base)];
  const next = flow({ ready: 'Todo' });
  await send('c-blair', { type: 'flowcfg.save', client_id: 's2', space: 'civic', base: 1, def: next });
  assert.equal(await run(2), 'done');
  const w = (await lastBoardWrite({ store: ms.store }, 'civic'))!;
  assert.deepEqual(w.projects[0].renamed, [{ from: 'READY', to: 'Todo' }]);
  assert.deepEqual(w.projects[0].created, []);
  assert.equal(w.projects[0].moved, false);
  assert.deepEqual(gh.names(), cols(next));
  assert.equal(gh.statusOf('a'), 'Todo', 'the item follows the rename');
  assert.equal(gh.statusOf('b'), 'Backlog');
});

test('the App may not write the Project: github_scope stored and sent, the version saved; no Status field: github_no_status; App missing: not_installed', async () => {
  const { ms, gh, run, send, sent } = world(['Backlog']);
  await send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def: flow({}) });
  assert.equal(ms.flowcfg.civic.length, 1);
  gh.setFail(new Error('github_graphql: Resource not accessible by integration'));
  assert.equal(await run(1), 'failed');
  assert.equal(sent.find(s => s.f.type === 'flowcfg.boardWritten')!.f.write.projects[0].error, 'github_scope');
  assert.equal((await lastBoardWrite({ store: ms.store }, 'civic'))!.projects[0].error, 'github_scope');
  assert.equal(gh.sets.length, 0);
  assert.equal(ghCode(new Error('github_no_status')), 'github_no_status');
  assert.equal(ghCode(new Error(NOT_INSTALLED)), NOT_INSTALLED);
  assert.equal(ghCode(new Error('github_403: forbidden')), 'github_scope');
  assert.equal(ghCode(new Error('github_500: x')), 'github');
});

test('statusOptions never drops an option nor its id; a later version makes an older job stale; a manual space queues nothing', async () => {
  const opts: StatusOption[] = [{ id: 'x', name: 'Old', color: 'RED', description: 'd' }, { id: 'y', name: 'Ready', color: 'GREEN', description: '' }];
  const out = { path: 'p', created: [], renamed: [], moved: false };
  const next = statusOptions(opts, flow({}).states, null, out)!;
  for (const o of opts) assert.ok(next.some(n => n.id === o.id && n.color === o.color && n.description === o.description), `${o.name} kept with its id`);
  assert.equal(next.length, opts.length + out.created.length);
  assert.equal(statusOptions(next.map((o, i) => ({ ...o, id: o.id ?? `n${i}` })), flow({}).states, null, { path: 'p', created: [], renamed: [], moved: false }), null);

  const { ms, run } = world(['Backlog']);
  ms.flowcfg.civic = [1, 2].map(v => saved(v, flow({})));
  assert.equal(await run(1), 'stale');
  const q = world(['Backlog']);
  q.ms.spaces.civic.driver = 'manual';
  await q.send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def: flow({}) });
  assert.deepEqual(q.jobs.filter(j => j.kind === 'ghboardsync'), []);
});

test('editor diff on a GitHub Project: from the polled Status options; never polled: nothing', async () => {
  const { ms, send } = world(['Backlog']);
  let r = await send('c-blair', { type: 'flowcfg.boardSync', client_id: 'b1', space: 'civic', states: flow({}).states });
  assert.deepEqual(r[0].sync, { projects: [] }, 'never read: no warning');
  await ms.store.putGithub({ space: 'civic', at: NOW, project: { title: 'App', url: 'https://github.com/orgs/acme/projects/4' }, items: [], columns: ['Backlog', 'Old'] });
  r = await send('c-blair', { type: 'flowcfg.boardSync', client_id: 'b2', space: 'civic', states: flow({}).states });
  const p = r[0].sync.projects[0];
  assert.equal(p.path, 'acme #4');
  assert.deepEqual(p.orphans, ['Old']);
  assert.deepEqual(p.missing, cols(flow({})).filter(c => c !== 'Backlog'));
});
