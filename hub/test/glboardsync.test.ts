// Flow columns written to the GitLab board at save (hub/src/glboardsync.ts, job `glboardsync`), against a stateful fake GitLab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { gitlabBoards, refreshGitlabBoard } from '../src/gitlabboard.ts';
import { gitlabBoardSync, lastBoardWrite } from '../src/glboardsync.ts';
import type { StoredGitlab } from '../src/gitlab.ts';
import { FLOW_TEMPLATES } from '../../protocol/flow-templates.ts';
import { EMPTY_TEAM } from '../../protocol/flowteam.ts';

const NOW = Date.parse('2026-11-23T10:00:00Z');
const TOKEN = 'glpat-...cccc';
const BLAIR = { kind: 'human' as const, id: 'blair' };

/** A project's labels, boards and lists; every write recorded; `fail`: status answered to every write. */
function fakeGitlab(start: Record<number, { labels: string[]; lists: string[] | null; group?: string[] }>) {
  const writes: { method: string; path: string; body: any }[] = [];
  let nid = 100;
  const proj: Record<number, { labels: any[]; boards: any[] }> = {};
  for (const [k, v] of Object.entries(start)) {
    const labels = [...v.labels.map(name => ({ id: nid++, name, color: '#8b95a1', is_project_label: true })), ...(v.group ?? []).map(name => ({ id: nid++, name, color: '#8b95a1', is_project_label: false }))];
    const lab = (n: string) => labels.find(l => l.name === n)!;
    proj[Number(k)] = { labels, boards: v.lists ? [{ id: nid++, name: 'Dev', lists: v.lists.map((n, i) => ({ id: nid++, position: i, label: lab(n) })) }] : [] };
  }
  let fail = 0;
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const m = /^\/api\/v4\/projects\/(\d+)(\/.*)$/.exec(u.pathname);
    if (!m) return json(404, {});
    const P = proj[Number(m[1])], p = m[2], method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method !== 'GET') { writes.push({ method, path: `${m[1]}${p}`, body }); if (fail) return json(fail, {}); }
    if (p === '/boards' && method === 'GET') return json(200, P.boards);
    if (p === '/boards' && method === 'POST') { P.boards.push({ id: nid++, name: body.name, lists: [] }); return json(201, P.boards.at(-1)); }
    if (p === '/labels' && method === 'GET') return json(200, P.labels);
    if (p === '/labels' && method === 'POST') {
      if (P.labels.some(l => l.name === body.name)) return json(409, {});
      P.labels.push({ id: nid++, name: body.name, color: body.color, is_project_label: true }); return json(201, P.labels.at(-1));
    }
    let x = /^\/labels\/(\d+)$/.exec(p);
    if (x && method === 'PUT') { const l = P.labels.find(l => l.id === Number(x![1])); if (!l) return json(404, {}); l.name = body.new_name; return json(200, l); }
    x = /^\/boards\/(\d+)\/lists$/.exec(p);
    if (x && method === 'POST') {
      const b = P.boards.find(b => b.id === Number(x![1]));
      const l = { id: nid++, position: b.lists.length, label: P.labels.find(l => l.id === body.label_id) };
      b.lists.push(l); return json(201, l);
    }
    x = /^\/boards\/(\d+)\/lists\/(\d+)$/.exec(p);
    if (x && method === 'PUT') {
      const b = P.boards.find(b => b.id === Number(x![1]));
      const order = b.lists.slice().sort((a: any, c: any) => a.position - c.position);
      const l = order.find((l: any) => l.id === Number(x![2]));
      order.splice(order.indexOf(l), 1); order.splice(body.position, 0, l);
      order.forEach((l: any, i: number) => { l.position = i; });
      return json(200, l);
    }
    if (p === '/issues' || p === '/merge_requests') return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  const lists = (k: number) => proj[k].boards[0]?.lists.slice().sort((a: any, c: any) => a.position - c.position).map((l: any) => l.label.name) ?? null;
  return { f, writes, proj, lists, setFail: (s: number) => { fail = s } };
}

function world(start: Parameters<typeof fakeGitlab>[0], queued = false) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair'], trusted: ['blair'], defaultAgent: 'gideon', agents: ['gideon'],
    names: { blair: 'Blair' }, version: 1, gitlab: true, driver: 'board' } as any;
  ms.admins.add('blair');
  const repos = Object.keys(start).map(k => ({ path: `acme/p${k}`, id: Number(k), url: `https://gitlab.com/acme/p${k}`, level: 40 }));
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'group', name: 't', user: 'bot', scopes: ['api'], expiresAt: null, rotatedAt: null, repos, at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab(start);
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, fr: any) => { sent.push({ to: c, f: fr }); return true } }, now: () => NOW, newId: () => 'id1',
    gitlab: { fetch: gl.f }, ...(queued ? { queueGithub: async (j: any) => { jobs.push(j) } } : {}) } as unknown as Deps;
  const send = async (c: string, frame: object) => { sent.length = 0; await handle(deps, c, BLAIR, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === c).map(s => s.f); };
  return { ms, deps, gl, send, jobs, sent };
}

/** The dev template with the given columns per state key. */
const flow = (cols: Record<string, string>) => {
  const def = structuredClone(FLOW_TEMPLATES.dev);
  def.states = def.states.map(s => cols[s.key] ? { ...s, column: cols[s.key] } : s);
  return def;
};
const cols = (def: ReturnType<typeof flow>) => def.states.map(s => s.column);

test('save on a GitLab board: missing labels and lists created in flow order, nothing deleted, board read again, result to the editor; a second run writes nothing', async () => {
  // No saved flow: the version before is the default flow on these lists (Backlog, Ready: nothing to rename).
  const { ms, deps, gl, send } = world({ 1: { labels: ['Backlog', 'Ready', 'bug'], lists: ['Ready', 'Backlog'] } });
  await refreshGitlabBoard(deps, 'civic');
  const def = flow({});
  const r = await send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def });
  assert.deepEqual(r.map(x => x.type), ['flowcfg.saved', 'flowcfg.boardWritten']);
  const w = r[1].write;
  assert.equal(w.version, 1);
  const want = cols(def);
  assert.deepEqual(w.projects[0].created, want.filter(c => c !== 'Backlog' && c !== 'Ready'));
  assert.equal(w.projects[0].moved, true);
  assert.equal(w.projects[0].error, undefined);
  assert.deepEqual(gl.lists(1), want, 'flow order');
  assert.ok(!gl.writes.some(x => x.method === 'DELETE'), 'nothing deleted');
  assert.deepEqual((await gitlabBoards(deps, 'civic'))![0].lists, want, 'lists read again');
  assert.deepEqual(await lastBoardWrite(deps, 'civic'), w);
  const g = await send('c-blair', { type: 'flowcfg.get', client_id: 'g1', space: 'civic' });
  assert.deepEqual(g[0].boardWrite, w, 'the editor gets the last write');
  // A redelivery of the same job stops on the claim; a fresh run on the same version as well.
  assert.equal(await gitlabBoardSync(deps, { kind: 'glboardsync', id: 'civic:1', space: 'civic', version: 1, by: 'blair', conn: 'c', client_id: 'x' }), 'duplicate');
  // A new save with the same columns: read, nothing to write.
  const n = gl.writes.length;
  ms.flowcfg.civic.push({ ...ms.flowcfg.civic[0], version: 2 });
  assert.equal(await gitlabBoardSync(deps, { kind: 'glboardsync', id: 'civic:2', space: 'civic', version: 2, by: 'blair', conn: 'c', client_id: 'x' }), 'done');
  assert.equal(gl.writes.length, n, 'idempotent: nothing written');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('rename: a column changed since the previous version renames its label (issues follow), never a second list; case-insensitive match', async () => {
  const base = flow({});
  const board = cols(base).map(c => c === 'Ready' ? 'READY' : c);
  // An orphan list (no state names it) between two columns: kept, moved after them.
  const { ms, deps, gl, send } = world({ 1: { labels: [...board, 'Old'], lists: [board[0], 'Old', ...board.slice(1)] } });
  ms.flowcfg.civic = [{ version: 1, by: 'blair', at: NOW, sha: 'x', def: base, team: structuredClone(EMPTY_TEAM) } as any];
  await refreshGitlabBoard(deps, 'civic');
  const next = flow({ ready: 'Todo' });
  const r = await send('c-blair', { type: 'flowcfg.save', client_id: 's2', space: 'civic', base: 1, def: next });
  assert.equal(r[0].type, 'flowcfg.saved');
  assert.deepEqual(r[1].write.projects[0].renamed, [{ from: 'READY', to: 'Todo' }]);
  assert.deepEqual(r[1].write.projects[0].created, []);
  assert.deepEqual(gl.lists(1), [...cols(next), 'Old'], 'renamed in place, orphan kept after the columns');
  assert.deepEqual(r[1].write.projects[0].moved, true);
  assert.ok(!gl.writes.some(x => x.method === 'DELETE'));
  const puts = gl.writes.filter(x => x.method === 'PUT' && /\/labels\//.test(x.path));
  assert.deepEqual(puts.map(x => x.body), [{ new_name: 'Todo' }]);
  assert.ok(!gl.writes.some(x => x.method === 'POST'), 'no label nor list created');
});

test('no board: created, then its lists; group label of a renamed column: refused with gitlab_group_label, the save stays', async () => {
  const { deps, gl, send } = world({ 1: { labels: [], lists: null }, 2: { labels: [], lists: ['Ready'], group: ['Ready'] } });
  // Project 2's list label is the group's (fake: the project label is absent, its list points to the group one).
  gl.proj[2].labels = gl.proj[2].labels.filter((l: any) => l.is_project_label === false);
  gl.proj[2].boards[0].lists[0].label = gl.proj[2].labels[0];
  await refreshGitlabBoard(deps, 'civic');
  const def = flow({});
  let r = await send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def });
  const [one, two] = r[1].write.projects;
  assert.equal(one.board, true);
  assert.deepEqual(gl.lists(1), cols(def));
  assert.equal(two.error, undefined, 'a column kept as is needs no rename');
  const next = flow({ ready: 'Todo' });
  r = await send('c-blair', { type: 'flowcfg.save', client_id: 's2', space: 'civic', base: 1, def: next });
  assert.equal(r[0].type, 'flowcfg.saved', 'the save stays');
  assert.equal(r[1].write.projects[1].error, 'gitlab_group_label');
  assert.deepEqual(r[1].write.projects[0].renamed, [{ from: 'Ready', to: 'Todo' }], 'the other project goes on');
});

test('read_api token: 403 → gitlab_scope stored and sent, the version saved; queued on the team hub, inline nowhere', async () => {
  const { ms, deps, gl, send } = world({ 1: { labels: ['Backlog'], lists: ['Backlog'] } });
  await refreshGitlabBoard(deps, 'civic');
  gl.setFail(403);
  const r = await send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def: flow({}) });
  assert.equal(r[0].type, 'flowcfg.saved');
  assert.equal(ms.flowcfg.civic.length, 1);
  assert.equal(r[1].write.projects[0].error, 'gitlab_scope');
  assert.equal((await lastBoardWrite(deps, 'civic'))!.projects[0].error, 'gitlab_scope');

  const q = world({ 1: { labels: ['Backlog'], lists: ['Backlog'] } }, true);
  await refreshGitlabBoard(q.deps, 'civic');
  const n = q.gl.writes.length;
  await q.send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def: flow({}) });
  assert.deepEqual(q.jobs.filter(j => j.kind === 'glboardsync').map(j => [j.id, j.version, j.conn, j.client_id]), [['civic:1', 1, 'c-blair', 's1']]);
  assert.equal(q.gl.writes.length, n, 'nothing written by the WebSocket Lambda');
});

test('a later version wins: an older job is stale; a space not driven by GitLab queues nothing', async () => {
  const { ms, deps } = world({ 1: { labels: [], lists: [] } });
  ms.flowcfg.civic = [1, 2].map(version => ({ version, by: 'blair', at: NOW, sha: 'x', def: flow({}), team: structuredClone(EMPTY_TEAM) } as any));
  assert.equal(await gitlabBoardSync(deps, { kind: 'glboardsync', id: 'civic:1', space: 'civic', version: 1, by: 'blair', conn: 'c', client_id: 'x' }), 'stale');
  const q = world({ 1: { labels: [], lists: [] } }, true);
  q.ms.spaces.civic.driver = 'manual';
  await q.send('c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 0, def: flow({}) });
  assert.deepEqual(q.jobs.filter(j => j.kind === 'glboardsync'), []);
});
