// Flow columns ↔ board lists (protocol/boardsync.ts) and the editor's `flowcfg.boardSync` frame (hub/src/flowhub.ts):
// what a save would change, nothing written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardSync, boardSyncEmpty, boardSyncOne } from '../../protocol/boardsync.ts';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { gitlabBoards, refreshGitlabBoard } from '../src/gitlabboard.ts';
import type { StoredGitlab } from '../src/gitlab.ts';
import { FLOW_TEMPLATES } from '../../protocol/flow-templates.ts';

const S = (...cols: [string, string][]) => cols.map(([key, column]) => ({ key, column }));
const FLOW = S(['backlog', 'Backlog'], ['ready', 'Ready'], ['doing', 'In progress'], ['approved', 'To merge']);

test('board already matching (case-insensitive, like state_of): nothing to do, no orphan', () => {
  const p = boardSyncOne('a/b', FLOW, ['backlog', 'READY', 'In Progress', 'to merge'])!;
  assert.deepEqual(p, { path: 'a/b', create: [], rename: [], reorder: null, orphans: [], missing: [] });
  assert.ok(boardSyncEmpty({ projects: [p] }));
});

test('create: states with no list, in flow order, missing in red; appended lists keep the order when it is the flow\'s', () => {
  const p = boardSyncOne('a/b', FLOW, ['Backlog', 'Ready'])!;
  assert.deepEqual(p.create, S(['doing', 'In progress'], ['approved', 'To merge']));
  assert.deepEqual(p.missing, ['In progress', 'To merge']);
  assert.deepEqual(p.rename, []);
  assert.equal(p.reorder, null);
  assert.equal(boardSyncEmpty({ projects: [p] }), false);
});

test('rename: same key, column changed since the previous version and its old list on the board → renamed, not created', () => {
  const next = S(['backlog', 'Backlog'], ['ready', 'Todo'], ['doing', 'In progress'], ['approved', 'To merge']);
  const p = boardSyncOne('a/b', next, ['Backlog', 'Ready', 'In progress', 'To merge'], FLOW)!;
  assert.deepEqual(p.rename, [{ key: 'ready', from: 'Ready', to: 'Todo' }]);
  assert.deepEqual(p.create, []);
  assert.deepEqual(p.missing, ['Todo']);
  assert.deepEqual(p.orphans, []);
  assert.equal(p.reorder, null, 'renamed in place');
  // The board's own case is kept in `from` (the name to PUT), the previous version's case does not matter.
  assert.deepEqual(boardSyncOne('a/b', next, ['backlog', 'READY', 'In progress', 'To merge'], FLOW)!.rename, [{ key: 'ready', from: 'READY', to: 'Todo' }]);
  // A case-only change is no change.
  assert.ok(boardSyncEmpty({ projects: [boardSyncOne('a/b', S(['backlog', 'BACKLOG']), ['Backlog'], S(['backlog', 'Backlog']))!] }));
});

test('rename falls back to create: no previous version, old list gone, or the old list now named by another state', () => {
  const next = S(['backlog', 'Backlog'], ['ready', 'Todo']);
  assert.deepEqual(boardSyncOne('a/b', next, ['Backlog', 'Ready'])!.create, S(['ready', 'Todo']), 'no previous version');
  assert.deepEqual(boardSyncOne('a/b', next, ['Backlog'], FLOW)!.create, S(['ready', 'Todo']), 'old list not on the board');
  // ready takes backlog's old name, backlog a new one: the Backlog list stays (now ready's), Inbox is created, Ready is orphaned.
  const swap = S(['backlog', 'Inbox'], ['ready', 'Backlog']);
  const p = boardSyncOne('a/b', swap, ['Backlog', 'Ready'], S(['backlog', 'Backlog'], ['ready', 'Ready']))!;
  assert.deepEqual(p.rename, [], 'Backlog is named by ready now: never renamed away');
  assert.deepEqual(p.create, S(['backlog', 'Inbox']));
  assert.deepEqual(p.orphans, ['Ready']);
});

test('orphans: lists no state names are kept (never deleted), listed after the flow\'s columns in board order', () => {
  const p = boardSyncOne('a/b', FLOW, ['QA', 'Backlog', 'Ready', 'Blocked', 'In progress', 'To merge'])!;
  assert.deepEqual(p.orphans, ['QA', 'Blocked']);
  assert.deepEqual(p.create, []);
  assert.deepEqual(p.reorder, ['Backlog', 'Ready', 'In progress', 'To merge', 'QA', 'Blocked']);
});

test('reorder: board order differs from the flow\'s → the wanted order with the board\'s names; after create and rename', () => {
  const p = boardSyncOne('a/b', FLOW, ['ready', 'Backlog', 'To merge', 'In progress'])!;
  assert.deepEqual(p.reorder, ['Backlog', 'ready', 'In progress', 'To merge']);
  assert.deepEqual(p.create, []);
  // A created column lands at the end; a state before it in the flow is not: reorder.
  const q = boardSyncOne('a/b', S(['backlog', 'Backlog'], ['ready', 'Ready'], ['doing', 'Doing']), ['Backlog', 'Doing'])!;
  assert.deepEqual(q.create, S(['ready', 'Ready']));
  assert.deepEqual(q.reorder, ['Backlog', 'Ready', 'Doing']);
  // A rename plus order change: the order is given with the new name.
  const r = boardSyncOne('a/b', S(['backlog', 'Backlog'], ['ready', 'Todo']), ['Ready', 'Backlog'], S(['backlog', 'Backlog'], ['ready', 'Ready']))!;
  assert.deepEqual(r.rename, [{ key: 'ready', from: 'Ready', to: 'Todo' }]);
  assert.deepEqual(r.reorder, ['Backlog', 'Todo']);
});

test('several GitLab projects: one diff each; a board never read (null) gives nothing and no warning', () => {
  const d = boardSync(FLOW, [{ path: 'g/one', lists: ['Backlog', 'Ready', 'In progress', 'To merge'] }, { path: 'g/sub/two', lists: ['Backlog'] }]);
  assert.deepEqual(d.projects.map(p => [p.path, p.create.map(s => s.column)]), [['g/one', []], ['g/sub/two', ['Ready', 'In progress', 'To merge']]]);
  assert.deepEqual(boardSync(FLOW, null), { projects: [] });
  assert.ok(boardSyncEmpty(boardSync(FLOW, null)));
  assert.equal(boardSyncOne('g/one', FLOW, null), null);
  // A project whose board has no list yet (read, empty): every column is created.
  assert.deepEqual(boardSync(FLOW, [{ path: 'g/x', lists: [] }]).projects[0].create.map(s => s.key), ['backlog', 'ready', 'doing', 'approved']);
});

// ------------------------------------------------------------- hub: lists per project, the editor's frame
const NOW = Date.parse('2026-11-23T10:00:00Z');
const TOKEN = 'glpat-...bbbb';
const BLAIR = { kind: 'human' as const, id: 'blair' };
const SAM = { kind: 'human' as const, id: 'sam' };
const lab = (name: string) => ({ id: 1, name, color: '#8b95a1' });

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gideon', agents: ['gideon'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1, gitlab: true, driver: 'board' } as any;
  ms.admins.add('blair');
  const repos = [{ path: 'acme/one', id: 1, url: 'https://gitlab.com/acme/one', level: 40 }, { path: 'acme/sub/two', id: 2, url: 'https://gitlab.com/acme/sub/two', level: 40 }];
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'group', name: 't', user: 'bot', scopes: ['api'], expiresAt: null, rotatedAt: null, repos, at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const lists: Record<number, string[]> = { 1: ['status::todo', 'status::doing'], 2: ['Backlog'] };
  const writes: string[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if ((init.method ?? 'GET') !== 'GET') writes.push(u.pathname);
    const m = /^\/api\/v4\/projects\/(\d+)\/(boards|issues|merge_requests)$/.exec(u.pathname);
    const body = !m ? null : m[2] === 'boards' ? [{ id: 5, name: 'Dev', lists: lists[Number(m[1])].map((n, i) => ({ position: i, label: lab(n) })) }] : [];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, fr: any) => { sent.push({ to: c, f: fr }); return true } }, now: () => NOW, newId: () => 'id1', gitlab: { fetch: f } } as unknown as Deps;
  const send = async (who: any, c: string, frame: object) => { sent.length = 0; await handle(deps, c, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === c).map(s => s.f); };
  return { ms, deps, send, writes };
}

test('flowcfg.boardSync: never read = nothing; then one diff per project against the default flow on the lists; admin only; nothing written', async () => {
  const { ms, deps, send, writes } = world();
  const states = S(['backlog', 'Backlog'], ['ready', 'status::todo'], ['doing', 'status::doing'], ['review', 'In review'], ['approved', 'To merge'], ['done', 'Done']);
  let r = await send(BLAIR, 'c-blair', { type: 'flowcfg.boardSync', client_id: 'b0', space: 'civic', states });
  assert.deepEqual(r.map(x => [x.type, x.sync?.projects]), [['flowcfg.boardSync', []]], 'board never read: no warning');

  await refreshGitlabBoard(deps, 'civic');
  assert.deepEqual(await gitlabBoards(deps, 'civic'), [{ path: 'acme/one', lists: ['status::todo', 'status::doing'] }, { path: 'acme/sub/two', lists: ['Backlog'] }]);
  r = await send(BLAIR, 'c-blair', { type: 'flowcfg.boardSync', client_id: 'b1', space: 'civic', states });
  const [one, two] = r[0].sync.projects;
  assert.equal(one.path, 'acme/one');
  assert.deepEqual(one.create.map((s: any) => s.column), ['Backlog', 'In review', 'To merge', 'Done']);
  assert.deepEqual(one.rename, []);
  assert.deepEqual(two.create.map((s: any) => s.column), ['status::todo', 'status::doing', 'In review', 'To merge', 'Done']);

  // A saved version renames: ready was `status::todo`, the editor now calls it `Todo`.
  const def = structuredClone(FLOW_TEMPLATES.dev);
  def.states = def.states.map(s => s.key === 'ready' ? { ...s, column: 'status::todo' } : s.key === 'doing' ? { ...s, column: 'status::doing' } : s);
  ms.flowcfg.civic = [{ version: 1, by: 'blair', at: NOW, sha: 'x', def, team: { agents: [] } } as any];
  const renamed = def.states.map(s => ({ key: s.key, column: s.key === 'ready' ? 'Todo' : s.column }));
  r = await send(BLAIR, 'c-blair', { type: 'flowcfg.boardSync', client_id: 'b2', space: 'civic', states: renamed });
  assert.deepEqual(r[0].sync.projects[0].rename, [{ key: 'ready', from: 'status::todo', to: 'Todo' }]);

  r = await send(SAM, 'c-sam', { type: 'flowcfg.boardSync', client_id: 'b3', space: 'civic', states });
  assert.equal(r[0].type, 'error');
  r = await send(BLAIR, 'c-blair', { type: 'flowcfg.boardSync', client_id: 'b4', space: 'civic', states: [{ key: 'x', column: 'y'.repeat(61) }] });
  assert.equal(r[0].type, 'error', 'column too long');
  assert.deepEqual(writes, [], 'nothing written to GitLab');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});
