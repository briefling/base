import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { gitlabBoard, gitlabSnapshot, mapGitlab, readGitlabBoard, READ_EVERY_MS } from '../src/gitlabboard.ts';
import type { StoredGitlab } from '../src/gitlab.ts';
import type { Deps } from '../src/router.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-test-token-aaaa';
const L = (name: string, color: string) => ({ id: 1, name, color, text_color: '#FFFFFF' });
const LISTS = ['status::todo', 'status::doing', 'status::review'];
const issue = (iid: number, title: string, labels: any[], state = 'opened') =>
  ({ iid, title, state, labels, assignees: [{ username: 'ana' }], web_url: `https://gitlab.com/acme/sub/app/-/issues/${iid}` });

test('mapping: status = first board list label (board order), left out of the chips; colours from GitLab; MR draft; closed dropped', () => {
  const items = mapGitlab('acme/sub/app', LISTS, [
    issue(1, 'Login', [L('front', '#2DA160'), L('status::todo', '#8b95a1')]),
    issue(2, 'Crash', [L('status::review', '#e9be74'), L('status::doing', '#1f75cb'), L('bug', '#dc143c')]),
    issue(3, 'Idea', []),
    issue(4, 'Old', [L('status::doing', '#1f75cb')], 'closed'),
    issue(5, 'Plain', ['docs', L('x', 'red')]),
  ], [{ iid: 1, title: 'Draft: fix', state: 'opened', draft: true, labels: [L('status::review', '#e9be74')], assignees: [], web_url: 'https://gitlab.com/acme/sub/app/-/merge_requests/1' }]);
  assert.deepEqual(items.map(i => [i.id, i.kind, i.status, i.state, i.labels ?? null, i.labelColors ?? null]), [
    ['gl:acme/sub/app:#1', 'issue', 'status::todo', 'OPEN', ['front'], ['2da160']],
    ['gl:acme/sub/app:#2', 'issue', 'status::doing', 'OPEN', ['status::review', 'bug'], ['e9be74', 'dc143c']], // doing comes first on the board
    ['gl:acme/sub/app:#3', 'issue', null, 'OPEN', null, null],
    ['gl:acme/sub/app:#5', 'issue', null, 'OPEN', ['docs', 'x'], ['', '']], // no colour (name only, or not hex)
    ['gl:acme/sub/app:!1', 'pr', 'status::review', 'DRAFT', null, null],
  ]);
  assert.equal(items[0].repo, 'acme/sub/app');
  assert.equal(items[0].number, 1);
  assert.deepEqual(items[0].assignees, ['ana']);
});

/** A fake gitlab.com with one project, its board, issues and MRs. */
function fakeGitlab() {
  const calls: string[] = [];
  const opts = { down: false };
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (opts.down) return json(503, {});
    const p = u.pathname.replace(/^\/api\/v4/, '');
    if (p === '/projects/42/boards') return json(200, [
      { id: 9, name: 'Other', lists: [] },
      { id: 7, name: 'Development', lists: [{ position: 1, label: L('status::doing', '#1f75cb') }, { position: 0, label: L('status::todo', '#8b95a1') }, { position: 2, assignee: { username: 'x' } }] }]);
    if (p === '/projects/42/issues') { assert.equal(u.searchParams.get('with_labels_details'), 'true'); return json(200, [issue(2, 'B', [L('status::doing', '#1f75cb')]), issue(1, 'A', [L('status::todo', '#8b95a1')]), issue(3, 'C', [])]); }
    if (p === '/projects/42/merge_requests') return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  return { f, calls, opts };
}

test('read: first board (lowest id), lists in position order, label lists only; items sorted by list, no status last', async () => {
  const gl = fakeGitlab();
  const snap = await readGitlabBoard(gl.f, 'https://gitlab.com', TOKEN, [{ path: 'acme/sub/app', id: 42, url: 'https://gitlab.com/acme/sub/app' }], 'civic', NOW);
  assert.equal(snap.forge, 'gitlab');
  assert.deepEqual(snap.project, { title: 'acme/sub/app · Development', url: 'https://gitlab.com/acme/sub/app/-/boards/7' });
  assert.deepEqual(snap.items.map(i => [i.title, i.status]), [['A', 'status::todo'], ['B', 'status::doing'], ['C', null]]);
});

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gaston', agents: ['gaston'], names: {}, version: 1 } as any;
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'personal', name: 't', user: 'bot', scopes: ['read_api'], expiresAt: null, rotatedAt: null, repos: [{ path: 'acme/sub/app', id: 42, url: 'https://gitlab.com/acme/sub/app', level: 30 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab();
  let now = NOW;
  const sent: any[] = [];
  const deps = { store: ms.store, sender: { send: async (_c: string, f: any) => { sent.push(f); return true } }, now: () => now, newId: () => 'id', gitlab: { fetch: gl.f } } as unknown as Deps;
  const replies: any[] = [];
  const read = async (who: string) => {
    try { await gitlabBoard.human(deps, { kind: 'human', id: who }, { type: 'glboard.read', client_id: 'c1', space: 'civic' }, async r => { replies.push(r); return true }, 'conn'); }
    catch (e: any) { replies.push({ type: 'error', code: e.code }) }
    return replies.at(-1);
  };
  return { ms, deps, gl, sent, replies, read, setNow: (x: number) => { now = x } };
}

test('glboard.read: members only; reads GitLab at most once a minute per space; a failure keeps the last items with error gitlab', async () => {
  const w = world();
  assert.equal((await w.read('stranger')).code, 'forbidden');
  await w.read('sam');
  const first = await gitlabSnapshot(w.deps, 'civic');
  assert.equal(first?.items.length, 3);
  const n = w.gl.calls.length;
  assert.equal(n, 3);
  // Within the minute: the stored snapshot to this connection, no GitLab call.
  w.setNow(NOW + 30_000);
  const r = await w.read('blair');
  assert.equal(r.event, 'github.updated');
  assert.equal(r.data.items.length, 3);
  assert.equal(w.gl.calls.length, n);
  // Later and GitLab down: the previous items stay, marked.
  w.setNow(NOW + READ_EVERY_MS + 1);
  w.gl.opts.down = true;
  await w.read('blair');
  const after = await gitlabSnapshot(w.deps, 'civic');
  assert.equal(after?.error, 'gitlab');
  assert.equal(after?.items.length, 3);
  // A failed snapshot is read again on the next entry, even within the minute.
  w.gl.opts.down = false;
  w.setNow(NOW + READ_EVERY_MS + 2);
  await w.read('blair');
  assert.equal((await gitlabSnapshot(w.deps, 'civic'))?.error, undefined);
});

test('glboard.read: a space with a GitHub Project keeps it; Board module off; not connected', async () => {
  const w = world();
  w.ms.spaces.civic = { ...w.ms.spaces.civic, github: { owner: 'o', project: 1, repos: [] } } as any;
  assert.equal((await w.read('sam')).code, 'no_board');
  w.ms.spaces.civic = { ...w.ms.spaces.civic, github: undefined, modulesOff: ['board'] } as any;
  assert.equal((await w.read('sam')).code, 'module_off');
  w.ms.spaces.civic = { ...w.ms.spaces.civic, modulesOff: [] } as any;
  await w.ms.store.deleteItem('civic', 'GITLAB', 'conn');
  assert.equal((await w.read('sam')).code, 'no_board');
  assert.equal(w.gl.calls.length, 0);
});

test('the token never leaves the hub: not in the snapshot nor any frame', async () => {
  const w = world();
  await w.read('sam');
  assert.ok(!JSON.stringify([w.replies, w.sent, await gitlabSnapshot(w.deps, 'civic')]).includes(TOKEN));
});
