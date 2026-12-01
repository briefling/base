import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { agentBody, ciOf, clip, fit, mergeableOf } from '../src/flowgitlab.ts';
import { BOARD_REPLY_MAX } from '../../protocol/flowboard.ts';
import type { StoredGitlab } from '../src/gitlab.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-flowtoken-0123456789';
const P = 'acme/sub/app';
const LISTS = ['status::todo', 'status::doing', 'status::review'];
const L = (name: string, color = '#1f75cb') => ({ name, color });
const iso = (min: number) => new Date(NOW - 3600_000 + min * 60_000).toISOString();
const MINI = { kind: 'instance' as const, id: 'mini' };
const BOT = 'project_42_bot_x';

/** A fake gitlab.com project 42: board, labels, issues, notes, MRs closing issues, members; records the writes. */
function fakeGitlab() {
  const writes: { method: string; path: string; body: any }[] = [];
  const lists = [...LISTS]; // the board's lists, in order (a test may rename them)
  const issues: any[] = [];
  const notes: Record<number, any[]> = {};
  const closers: Record<number, any[]> = {};
  const mrs: Record<number, any> = {};
  const labels = [...LISTS.map(n => L(n)), L('bug', '#dc143c'), L('dev::kevin')].map(l => ({ ...l, description: '' }));
  let nid = 500;
  const add = (iid: number, author = 'lead', ls: any[] = [L('status::todo')]) => {
    issues.push({ iid, title: `Issue ${iid}`, state: 'opened', labels: ls, author: { username: author }, created_at: iso(iid), updated_at: iso(iid),
      user_notes_count: 0, merge_requests_count: 0, web_url: `https://gitlab.com/${P}/-/issues/${iid}` });
    notes[iid] = [];
  };
  const note = (iid: number, author: string, body: string, system = false) => {
    notes[iid].push({ id: ++nid, body, author: { username: author }, system, created_at: iso(10 + nid - 500) });
    issues.find(i => i.iid === iid).user_notes_count = notes[iid].filter(n => !n.system).length;
  };
  const mr = (iid: number, issue: number, x: any) => {
    mrs[iid] = { iid, web_url: `https://gitlab.com/${P}/-/merge_requests/${iid}`, author: { username: 'kevin-bot' }, created_at: iso(20), ...x };
    (closers[issue] ??= []).push({ iid, project_id: 42, state: 'opened', web_url: mrs[iid].web_url });
    issues.find(i => i.iid === issue).merge_requests_count = closers[issue].length;
  };
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const p = u.pathname.replace(/^\/api\/v4\/projects\/42/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method !== 'GET') writes.push({ method, path: p, body });
    if (p === '/boards') return json(200, [{ id: 7, name: 'Dev', lists: lists.map((n, i) => ({ position: i, label: L(n) })) }]);
    if (p === '/labels') return json(200, labels);
    if (p === '/members/all') return json(200, [{ username: 'Lead', access_level: 40, state: 'active' }, { username: 'rep', access_level: 20, state: 'active' }]);
    if (p === '/issues') return json(200, issues.filter(i => i.state === u.searchParams.get('state')));
    if (p === '/merge_requests') return json(200, Object.values(mrs));
    let m = /^\/issues\/(\d+)\/notes$/.exec(p);
    if (m && method === 'POST') { notes[+m[1]].push({ id: ++nid, body: body.body, author: { username: BOT }, system: false, created_at: iso(50) }); return json(201, notes[+m[1]].at(-1)); }
    if (m) {
      const all = notes[+m[1]] ?? [];
      const asc = u.searchParams.get('sort') === 'asc';
      const per = Number(u.searchParams.get('per_page') ?? 20), page = Number(u.searchParams.get('page') ?? 1);
      const sorted = asc ? all : [...all].reverse();
      return json(200, sorted.slice((page - 1) * per, page * per));
    }
    m = /^\/issues\/(\d+)\/notes\/(\d+)$/.exec(p);
    if (m && method === 'PUT') { const n = notes[+m[1]].find(x => x.id === +m![2]); n.body = body.body; return json(200, n); }
    m = /^\/issues\/(\d+)\/closed_by$/.exec(p);
    if (m) return json(200, closers[+m[1]] ?? []);
    m = /^\/merge_requests\/(\d+)$/.exec(p);
    if (m) return mrs[+m[1]] ? json(200, mrs[+m[1]]) : json(404, {});
    m = /^\/issues\/(\d+)$/.exec(p);
    if (m) {
      const i = issues.find(x => x.iid === Number(m![1]));
      if (!i) return json(404, {});
      if (method === 'PUT') {
        const rm = String(body.remove_labels ?? '').split(',').filter(Boolean), ad = String(body.add_labels ?? '').split(',').filter(Boolean);
        i.labels = [...i.labels.filter((l: any) => !rm.includes(l.name)), ...ad.filter(n => !i.labels.some((l: any) => l.name === n)).map(n => L(n))];
      }
      return json(200, i);
    }
    return json(404, {});
  }) as typeof fetch;
  return { f, writes, lists, issues, notes, add, note, mr };
}

function world(opts: { staffed?: boolean; driven?: boolean } = {}) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair'], trusted: ['blair'], defaultAgent: 'kevin', agents: ['kevin', 'gaston'],
    names: { blair: 'Blair' }, version: 1, driver: opts.driven === false ? 'briefling' : 'board', gitlab: true, identities: ['kevin-bot'] } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['kevin', 'gaston'] } as any;
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'project', name: 't', user: BOT, scopes: ['api'], expiresAt: null, rotatedAt: null,
      repos: [{ path: P, id: 42, url: `https://gitlab.com/${P}`, level: 40 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  if (opts.staffed !== false) ms.store.putFlowVersion('civic', { version: 1, by: 'blair', at: NOW, sha: 'x', def: {} as any,
    team: { agents: [{ name: 'kevin', roles: ['dev'], identity: '', limits: {}, sheet: '' }, { name: 'gaston', roles: [], identity: '', limits: {}, sheet: '' }], trusted_authors: [], trusted_bots: [], culture: '' } });
  const gl = fakeGitlab();
  let n = 0;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true } }, now: () => NOW,
    newId: () => `id${String(++n).padStart(4, '0')}`, gitlab: { fetch: gl.f } } as unknown as Deps;
  const send = async (frame: object, who: any = MINI) => { sent.length = 0; await handle(deps, 'c-mini', who, JSON.stringify({ v: 2, client_id: 'q1', space: 'civic', agent: 'kevin', ...frame }));
    return sent.filter(s => s.to === 'c-mini').map(s => s.f).at(-1); };
  return { ms, deps, gl, sent, send };
}
const noToken = (w: ReturnType<typeof world>) => { for (const s of w.sent) assert.ok(!JSON.stringify(s.f).includes(TOKEN), 'the token never leaves the hub'); };

test('board.read: open issues with column, notes, trust, MRs that close them (merge status, head pipeline); one ref; the token in no frame', async () => {
  const w = world();
  w.gl.add(1, 'lead', [L('status::doing'), L('bug'), L('dev::kevin')]);
  w.gl.add(2, 'stranger', []);
  w.gl.note(1, 'lead', 'go ahead');
  w.gl.note(1, 'rep', 'me too');
  w.gl.note(1, 'lead', 'changed the description', true);
  w.gl.note(1, BOT, 'started\n\n<!-- uns:agent=kevin -->');
  w.gl.mr(3, 1, { sha: 'abc', detailed_merge_status: 'mergeable', head_pipeline: { sha: 'abc', status: 'failed' } });
  const r = await w.send({ type: 'board.read' });
  assert.equal(r.type, 'board.items');
  assert.equal(r.me, BOT);
  const [one, two] = r.items;
  assert.deepEqual([one.repo, one.number, one.column, one.labels, one.author, one.trusted], [P, 1, 'status::doing', ['bug', 'dev::kevin'], 'lead', true]);
  assert.deepEqual(one.notes.map((x: any) => [x.author, x.trusted]), [['lead', true], ['rep', false], [BOT, true]], 'system notes left out; Reporter untrusted; token user trusted');
  assert.deepEqual(one.mrs, [{ number: 3, url: `https://gitlab.com/${P}/-/merge_requests/3`, head: 'abc', mergeable: 'MERGEABLE', ci: 'FAILURE', author: 'kevin-bot', trusted: true, created: iso(20) }]);
  assert.deepEqual([two.number, two.column, two.trusted, two.notes, two.mrs], [2, null, false, [], []]);
  const only = await w.send({ type: 'board.read', ref: `${P}#2` });
  assert.deepEqual(only.items.map((x: any) => x.number), [2]);
  w.gl.issues[1].state = 'closed';
  assert.deepEqual((await w.send({ type: 'board.read', ref: `${P}#2` })).items, [], 'a closed issue: no item');
  assert.equal(w.gl.writes.length, 0);
  noToken(w);
});

test('board.read: the approval marker counts only on an issue the token\'s user wrote', async () => {
  const w = world();
  w.gl.add(1, BOT, []);
  w.gl.add(2, 'lead', []);
  w.gl.issues[0].description = 'Spec\n\n<!-- briefling:approved-by=blair -->';
  w.gl.issues[1].description = 'Spec\n\n<!-- briefling:approved-by=blair -->';
  const [mine, other] = (await w.send({ type: 'board.read' })).items;
  assert.deepEqual([mine.number, mine.approved, other.number, other.approved], [1, 'blair', 2, undefined]);
});

test('board.read / board.write gates: instance only, its agent, staffed, GitLab-driven, connected project', async () => {
  const w = world();
  w.gl.add(1);
  assert.equal((await w.send({ type: 'board.read' }, { kind: 'human', id: 'blair' })).code, 'unknown_type', 'not a human frame');
  assert.equal((await w.send({ type: 'board.read', agent: 'other' })).code, 'forbidden');
  assert.equal((await w.send({ type: 'board.read', agent: 'gaston' })).code, 'not_staffed', 'no role in the flow');
  assert.equal((await w.send({ type: 'board.write', ref: 'other/proj#1', op: 'comment', body: 'x' })).code, 'repo_not_attached');
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'delete' })).code, 'bad_frame');
  assert.equal((await world({ staffed: false }).send({ type: 'board.read' })).code, 'not_staffed');
  assert.equal((await world({ driven: false }).send({ type: 'board.read' })).code, 'not_board');
  noToken(w);
});

test('board.write: move = the list label added and the others removed in one update; labels checked against the project', async () => {
  const w = world();
  w.gl.add(1, 'lead', [L('status::todo'), L('bug')]);
  const r = await w.send({ type: 'board.write', ref: `${P}#1`, op: 'move', column: 'Status::Doing' });
  assert.deepEqual([r.type, r.ref, r.op], ['board.written', `${P}#1`, 'move']);
  assert.deepEqual(w.gl.writes.filter(x => x.method === 'PUT')[0], { method: 'PUT', path: '/issues/1', body: { add_labels: 'status::doing', remove_labels: 'status::todo,status::review' } });
  assert.deepEqual(w.gl.issues[0].labels.map((l: any) => l.name), ['bug', 'status::doing']);
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'move', column: 'Done' })).code, 'bad_column');
  w.gl.writes.length = 0;
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'labels', add: ['nope'] })).code, 'bad_label', 'GitLab would create it');
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'labels', add: ['status::review'] })).code, 'bad_label', 'a column goes through move');
  assert.equal(w.gl.writes.length, 0);
  await w.send({ type: 'board.write', ref: `${P}#1`, op: 'labels', add: ['needs:human', 'dev::kevin'], remove: ['BUG'] });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'PUT', path: '/issues/1', body: { add_labels: 'needs:human,dev::kevin', remove_labels: 'bug' } });
  noToken(w);
});

test('board.write: comment carries the agent marker; status note edited in place (created once); another agent\'s marker refused', async () => {
  const w = world();
  w.gl.add(1);
  await w.send({ type: 'board.write', ref: `${P}#1`, op: 'comment', body: 'Looking at it' });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'POST', path: '/issues/1/notes', body: { body: 'Looking at it\n\n<!-- uns:agent=kevin -->' } });
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'comment', body: 'x <!-- uns:agent=gaston -->' })).code, 'bad_body');
  const st = (beat: number) => `🟢 working\n\n<!-- uns:agent=kevin -->\n<!-- uns:status agent=kevin state=working since=100 beat=${beat} -->`;
  assert.equal((await w.send({ type: 'board.write', ref: `${P}#1`, op: 'comment', body: st(1) })).code, 'bad_body', 'a status goes through status');
  w.gl.note(1, 'lead', '<!-- uns:status agent=kevin state=done since=1 beat=1 -->'); // a human pasting a marker: not ours
  await w.send({ type: 'board.write', ref: `${P}#1`, op: 'status', body: st(1) });
  await w.send({ type: 'board.write', ref: `${P}#1`, op: 'status', body: st(2) });
  const writes = w.gl.writes.map(x => `${x.method} ${x.path}`);
  assert.deepEqual(writes.slice(1), ['POST /issues/1/notes', `PUT /issues/1/notes/${w.gl.notes[1].at(-1).id}`]);
  assert.equal(w.gl.notes[1].at(-1).body, st(2));
  noToken(w);
});

test('flow.task on a GitLab-driven space: a nested project path is a valid ref, the thread links the GitLab issue', async () => {
  const w = world();
  w.ms.flowPilots ??= {};
  await w.ms.store.putFlowPilot('civic', { agent: 'kevin', state: 'piloted', by: 'blair', at: 1, since: 1 } as any);
  const r = await w.send({ type: 'flow.task', ref: `${P}#4`, key: `civic|${P}#4|dev|assigned|0`, trigger: 'dev.assigned', title: 'Fix it' });
  assert.deepEqual([r.type, r.status], ['flow.result', 'started']);
  const t = Object.values(w.ms.threads).find((x: any) => x.issue?.number === 4) as any;
  assert.deepEqual(t.issue, { repo: P, number: 4, url: `https://gitlab.com/${P}/-/issues/4` });
  assert.equal((await w.send({ type: 'flow.task', ref: 'acme/other#4', key: 'k', trigger: 'dev.assigned', title: 'x' })).code, 'repo_not_attached');
});

test('flow config of a GitLab-driven space: config.yml names the gitlab board and the connected projects', async () => {
  const w = world();
  const { flowTargetOf } = await import('../src/flowhub.ts');
  const { configYaml, EMPTY_TEAM } = await import('../../protocol/flowteam.ts');
  const t = await flowTargetOf(w.deps, w.ms.spaces.civic as any);
  assert.deepEqual(t, { space: 'civic', board: { type: 'gitlab' }, repos: [P] });
  const yml = configYaml({ name: 'dev' } as any, EMPTY_TEAM, t);
  assert.match(yml, /board:\n      type: "?gitlab"?\n    repos:\n      - "?acme\/sub\/app"?/);
});

test('default flow on a GitLab board (§ 15): columns = the board lists, by known name then position; one equal to a template column never shared', async () => {
  const { boardColumns, defaultFlowDef } = await import('../src/flowdefault.ts');
  const { validateFlow } = await import('../../protocol/flowcfg.ts');
  assert.deepEqual(boardColumns(LISTS), { ready: 'status::todo', doing: 'status::doing', review: 'status::review' });
  assert.deepEqual(boardColumns(['Icebox', 'Sprint', 'Building', 'Checking', 'Shipped']), { backlog: 'Icebox', done: 'Shipped', ready: 'Sprint', doing: 'Building', review: 'Checking' });
  assert.deepEqual(boardColumns(['status::to_do', 'status::In Progress', 'To merge']), { ready: 'status::to_do', doing: 'status::In Progress', approved: 'To merge' });
  const cols = (l: string[]) => Object.fromEntries(defaultFlowDef(l).states.map(s => [s.key, s.column]));
  assert.deepEqual(cols(LISTS), { backlog: 'Backlog', ready: 'status::todo', doing: 'status::doing', review: 'status::review', approved: 'To merge', done: 'Done' });
  assert.deepEqual(cols([]), { backlog: 'Backlog', ready: 'Ready', doing: 'In progress', review: 'In review', approved: 'To merge', done: 'Done' }, 'no list: the template');
  // a list named like another state's template column (« Done » for doing by position): never two states on one column
  const odd = cols(['Sprint', 'Done']);
  assert.equal(odd.ready, 'Sprint');
  assert.deepEqual(validateFlow(defaultFlowDef(['Sprint', 'Done'])), []);
  assert.equal(new Set(Object.values(odd).map(c => c.toLowerCase())).size, 6);
});

test('committed fixture hermes-plugin/tests/flow/data/bundle-gitlab-default is what scripts/flow-fixtures.ts generates now', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join, relative } = await import('node:path');
  const { GITLAB_DEFAULT_DIR: D, GITLAB_DEFAULT_LISTS, gitlabDefaultFixtures } = await import('../../scripts/flow-fixtures.ts');
  assert.deepEqual(GITLAB_DEFAULT_LISTS, LISTS);
  const want = gitlabDefaultFixtures();
  const onDisk = readdirSync(D, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => relative(D, join(e.parentPath, e.name))).sort();
  assert.deepEqual(onDisk, want.map(f => f.path).sort(), 'run `node scripts/flow-fixtures.ts`');
  for (const f of want) assert.equal(readFileSync(join(D, f.path), 'utf8'), f.text, `${f.path}: run \`node scripts/flow-fixtures.ts\``);
});

test('default flow (v0) follows the GitLab lists: sent with status::todo as ready, sent again when the lists change, never once a flow is saved', async () => {
  const w = world({ staffed: false });
  const { pollGitlabSpace } = await import('../src/gitlabboard.ts');
  w.ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['kevin', 'gaston'], plugin: { version: '0.3.99', at: NOW, noUns: ['kevin'] } } as any;
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  const configs = () => w.sent.filter(s => s.to === 'c-mini' && s.f.type === 'flow.config').map(s => s.f);
  const flowYml = (c: any) => c.files.find((x: any) => x.path === 'flows/dev.yml').text;
  w.gl.add(1);
  w.sent.length = 0;
  await pollGitlabSpace(w.deps, 'civic', true);
  let [c] = configs();
  assert.equal(c?.version, 0, 'first read of the lists: the default bundle');
  assert.match(flowYml(c), /key: "?ready"?\n {4}column: "?status::todo"?/);
  assert.match(flowYml(c), /key: "?doing"?\n {4}column: "?status::doing"?/);
  assert.match(c.files.find((x: any) => x.path === 'config.yml').text, /type: "?gitlab"?/);
  noToken(w);
  // same lists: nothing sent again
  w.sent.length = 0;
  w.gl.add(2);
  await pollGitlabSpace(w.deps, 'civic', true);
  assert.equal(configs().length, 0);
  // a list renamed on GitLab: version 0 again, a new sha, the new column
  w.gl.lists[0] = 'status::ready';
  w.sent.length = 0;
  await pollGitlabSpace(w.deps, 'civic', true);
  const [c2] = configs();
  assert.equal(c2?.version, 0);
  assert.notEqual(c2.sha, c.sha);
  assert.match(flowYml(c2), /key: "?ready"?\n {4}column: "?status::ready"?/);
  // a flow saved in the editor (v1): its columns stay, a list change pushes no default bundle
  w.ms.store.putFlowVersion('civic', { version: 1, by: 'blair', at: NOW, sha: 'x', def: {} as any, team: { agents: [], trusted_authors: [], trusted_bots: [], culture: '' } });
  w.gl.lists[0] = 'status::todo';
  w.sent.length = 0;
  await pollGitlabSpace(w.deps, 'civic', true);
  assert.equal(configs().filter(f => f.version === 0).length, 0);
});

test('pure helpers: merge status, pipeline, clipping, reply fit, agent body', () => {
  assert.deepEqual(['mergeable', 'conflict', 'need_rebase', 'checking', undefined].map(mergeableOf), ['MERGEABLE', 'CONFLICTING', 'CONFLICTING', 'UNKNOWN', 'UNKNOWN']);
  assert.deepEqual([ciOf({ sha: 'a', status: 'success' }, 'a'), ciOf({ sha: 'b', status: 'success' }, 'a'), ciOf({ sha: 'a', status: 'running' }, 'a'), ciOf(null, 'a')], ['SUCCESS', null, 'PENDING', null]);
  const long = 'x'.repeat(5000) + '<!-- uns:status agent=k state=working since=1 beat=2 -->';
  assert.ok(clip(long).length < 3000 && clip(long).endsWith('beat=2 -->'), 'the tail (status marker) survives');
  const big = Array.from({ length: 60 }, (_, i) => ({ repo: P, number: i + 1, title: 't', url: '', column: null, labels: [], author: 'a', trusted: true, created: '',
    notes: Array.from({ length: 30 }, (_, k) => ({ id: k, author: 'a', trusted: true, body: 'y'.repeat(3000), created: '' })), mrs: [] }));
  const out = fit(big);
  assert.ok(out && JSON.stringify(out).length <= BOARD_REPLY_MAX);
  assert.equal(agentBody('hi', 'kevin', false), 'hi\n\n<!-- uns:agent=kevin -->');
  assert.throws(() => agentBody('', 'kevin', false));
});
