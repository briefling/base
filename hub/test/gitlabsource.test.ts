// Flow config and memory import from a GitLab project (hub/src/gitlabsource.ts): a fake GitLab with GitLab's own
// semantics (paged recursive tree, base64 blobs, commits API with `last_commit_id`), standalone (inline) and team hub (queued).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { gitBlobId, flowCommit, flowGitRead, refreshFlowGit } from '../src/flowgit.ts';
import { memoryImport } from '../src/memimport.ts';
import { gitlabGit, pollGitlabFlowGit } from '../src/gitlabsource.ts';
import type { StoredGitlab } from '../src/gitlab.ts';
import { FLOW_TEMPLATES } from '../../protocol/flow-templates.ts';
import type { FlowTeam } from '../../protocol/flowteam.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-abcdefghij0123456789';
const P = 'acme/sub/hq';
const BLAIR = { kind: 'human' as const, id: 'blair' };
const SAM = { kind: 'human' as const, id: 'sam' };
const MINI = { kind: 'instance' as const, id: 'mini' };
const TEAM = (over: Partial<FlowTeam> = {}): FlowTeam => ({ agents: [{ name: 'gideon', roles: ['pm', 'dev'], identity: 'gideon-acme', limits: { max_cost_per_day: 5, poll_min: 2 }, sheet: '# Gideon\n' }],
  trusted_authors: [], trusted_bots: [], culture: 'Be kind.\n', ...over });
const memNote = (author: string, body: string) => `---\nauthor: ${author}\n---\n${body}\n`;

/** In-memory GitLab project 42: snapshots per commit, `main`, GitLab's REST shapes. */
function fakeGitlab(files: Record<string, string>) {
  const commits = new Map<string, { snap: Record<string, string>; author: string; paths: string[]; parent: string | null }>();
  const branches = new Map<string, string>();
  let n = 0;
  const put = (snap: Record<string, string>, author: string, paths: string[], parent: string | null) => {
    const id = (++n).toString(16).padStart(40, 'a'); commits.set(id, { snap, author, paths, parent }); return id;
  };
  branches.set('main', put({ ...files }, 'Blair', Object.keys(files), null));
  const lastOf = (from: string, path: string) => { for (let c: string | null = from; c; c = commits.get(c)!.parent) if (commits.get(c)!.paths.includes(path)) return c; return null; };
  const outside = (changes: Record<string, string | null>, author = 'Jordan') => {
    const head = branches.get('main')!; const snap = { ...commits.get(head)!.snap };
    for (const [k, v] of Object.entries(changes)) { if (v === null) delete snap[k]; else snap[k] = v; }
    branches.set('main', put(snap, author, Object.keys(changes), head));
  };
  const calls: string[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if ((init.headers as any).Authorization !== `Bearer ${TOKEN}`) return json(401, { message: '401 Unauthorized' });
    assert.ok(u.pathname.startsWith('/api/v4/projects/42'), u.pathname);
    const p = decodeURIComponent(u.pathname.slice('/api/v4/projects/42'.length));
    const q = u.searchParams, method = init.method ?? 'GET';
    calls.push(`${method} ${p || '/'}`);
    if (p === '' && method === 'GET') return json(200, { id: 42, default_branch: 'main' });
    let m = /^\/repository\/branches\/(.+)$/.exec(p);
    if (m) { const h = branches.get(m[1]); return h ? json(200, { name: m[1], commit: { id: h } }) : json(404, { message: '404 Branch Not Found' }); }
    if (p === '/repository/tree') {
      const c = commits.get(q.get('ref')!) ?? commits.get(branches.get(q.get('ref')!) ?? '');
      if (!c) return json(404, {});
      assert.equal(q.get('recursive'), 'true');
      const all = Object.entries(c.snap).sort().map(([path, t]) => ({ id: gitBlobId(t), name: path.split('/').pop(), type: 'blob', path, mode: '100644' }));
      const per = Number(q.get('per_page')), page = Number(q.get('page'));
      return json(200, all.slice((page - 1) * per, page * per));
    }
    m = /^\/repository\/blobs\/([0-9a-f]{40})$/.exec(p);
    if (m) { for (const c of commits.values()) for (const t of Object.values(c.snap)) if (gitBlobId(t) === m[1]) return json(200, { sha: m[1], encoding: 'base64', content: Buffer.from(t).toString('base64') }); return json(404, {}); }
    if (p === '/repository/commits' && method === 'GET') {
      const ref = q.get('ref_name')!, from = commits.has(ref) ? ref : branches.get(ref);
      const last = from ? lastOf(from, q.get('path')!) : null;
      return json(200, last ? [{ id: last, author_name: commits.get(last)!.author }] : []);
    }
    if (p === '/repository/commits' && method === 'POST') {
      const b = JSON.parse(String(init.body));
      const head = branches.get(b.branch)!; const snap = { ...commits.get(head)!.snap };
      for (const a of b.actions) {
        // GitLab: an update/delete whose last_commit_id is not the file's last commit = 400; a create over a file = 400.
        if (a.action === 'create' && a.file_path in snap) return json(400, { message: 'A file with this name already exists' });
        if ((a.action === 'update' || a.action === 'delete') && !(a.file_path in snap)) return json(400, { message: 'A file with this name doesn\'t exist' });
        if (a.last_commit_id && a.last_commit_id !== lastOf(head, a.file_path)) return json(400, { message: 'You are attempting to update a file that has changed since you started editing it.' });
        if (a.action === 'delete') delete snap[a.file_path]; else snap[a.file_path] = a.content;
      }
      const id = put(snap, 'project_42_bot', b.actions.map((a: any) => a.file_path), head);
      branches.set(b.branch, id);
      return json(201, { id, message: b.commit_message });
    }
    return json(404, {});
  }) as typeof fetch;
  return { f, calls, outside, head: () => commits.get(branches.get('main')!)!.snap, headSha: () => branches.get('main')!, log: () => [...commits.values()] };
}

function world(opts: { queued?: boolean; files?: Record<string, string> } = {}) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gideon', agents: ['gideon'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1, gitlab: true } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gideon'] } as any;
  ms.admins.add('blair');
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'project', name: 't', user: 'project_42_bot_x', scopes: ['api'], expiresAt: null, rotatedAt: null,
      repos: [{ path: P, id: 42, url: `https://gitlab.com/${P}`, level: 40 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab(opts.files ?? { 'README.md': '# HQ\n', 'hq/config.yml': 'old: true\n', 'hq/agents/jordan.md': '# Jordan\n',
    'memory/shared/a.md': 'Shared note A.\n', 'memory/agents/gideon/b.md': memNote('gideon', 'Learned B.'), 'memory/inbox/x.md': 'not curated' });
  let n = 0;
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true } }, now: () => NOW, newId: () => `id${String(++n).padStart(4, '0')}`,
    gitlab: { fetch: gl.f }, ...(opts.queued ? { queueGithub: async (j: any) => { jobs.push(j) } } : {}) } as unknown as Deps;
  const send = async (who: any, c: string, frame: object) => { sent.length = 0; await handle(deps, c, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === c).map(s => s.f); };
  return { ms, deps, gl, sent, jobs, send };
}
const src = { repo: P, branch: 'main', dir: 'hq' };
const answer = (fs: any[]) => fs.find(f => f.type === 'error' || f.type === 'flowcfg.saved') as any;

test('GitLab flow source (standalone, inline): the editor lists the project, a save is one commit of the changed bundle files only, the agents get the head', async () => {
  const { ms, deps, gl, sent, send } = world();
  await send(MINI, 'c-mini', { type: 'subscribe', spaces: ['civic'] });
  const got = await send(BLAIR, 'c-blair', { type: 'flowcfg.get', client_id: 'g', space: 'civic' });
  assert.deepEqual((got.find(f => f.type === 'flowcfg') as any).sources, [P], 'the GitLab project is a possible source');
  let r = await send(BLAIR, 'c-blair', { type: 'flowcfg.head', client_id: 'h', space: 'civic', source: src });
  assert.deepEqual(r.map(f => [f.type, f.head]), [['flowcfg.git', gl.headSha()]]);
  const head0 = gl.headSha();
  r = await send(BLAIR, 'c-blair', { type: 'flowcfg.save', client_id: 's0', space: 'civic', base: 0, def: structuredClone(FLOW_TEMPLATES.dev), team: TEAM(), source: src, head: head0 });
  const saved = answer(r);
  assert.equal(saved?.type, 'flowcfg.saved', saved?.code);
  assert.equal(saved.version.commit, gl.headSha());
  const c = gl.log().at(-1)!;
  assert.ok(c.paths.every(p => p.startsWith('hq/')) && c.paths.includes('hq/config.yml') && c.paths.includes('hq/culture.md'), c.paths.join());
  assert.deepEqual([gl.head()['README.md'], gl.head()['hq/agents/jordan.md']], ['# HQ\n', '# Jordan\n'], 'nothing else touched');
  assert.deepEqual(ms.flowcfg.civic[0].source, src);
  const f = sent.filter(s => s.to === 'c-mini' && s.f.type === 'flow.config').map(s => s.f).at(-1);
  assert.equal(f.commit, gl.headSha());
  assert.ok(f.files.some((x: any) => x.path === 'agents/jordan.md'), 'the repo\'s own files reach the agents');
  // the token never leaves the hub
  assert.ok(!JSON.stringify(sent).includes(TOKEN));
  // unchanged poll: head read only
  gl.calls.length = 0;
  assert.equal((await refreshFlowGit(deps, 'civic')).state, 'same');
  assert.deepEqual(gl.calls, ['GET /repository/branches/main']);
});

test('GitLab flow source: an outside edit of another file does not block; of a saved file = changed_meanwhile with its last commit; the poll pushes outside commits', async () => {
  const { deps, gl, sent, send } = world();
  await send(MINI, 'c-mini', { type: 'subscribe', spaces: ['civic'] });
  let r = answer(await send(BLAIR, 'c-blair', { type: 'flowcfg.save', client_id: 's0', space: 'civic', base: 0, def: structuredClone(FLOW_TEMPLATES.dev), team: TEAM(), source: src, head: gl.headSha() }));
  assert.equal(r.type, 'flowcfg.saved', r.code);
  gl.outside({ 'hq/playbooks/dev/take.md': 'changed outside\n' });
  // culture only: committed over the outside commit, which stays
  r = answer(await send(BLAIR, 'c-blair', { type: 'flowcfg.save', client_id: 's1', space: 'civic', base: 1, def: structuredClone(FLOW_TEMPLATES.dev), team: TEAM({ culture: 'Kinder.\n' }), source: src, head: r.version.commit }));
  assert.equal(r.type, 'flowcfg.saved', r.code);
  assert.deepEqual(gl.log().at(-1)!.paths, ['hq/culture.md']);
  assert.equal(gl.head()['hq/playbooks/dev/take.md'], 'changed outside\n');
  const read = r.version.commit;
  gl.outside({ 'hq/playbooks/dev/take.md': 'changed outside again\n' });
  // that playbook edited from the old base: refused, the file and who changed it, nothing committed
  const n = gl.log().length;
  const def = structuredClone(FLOW_TEMPLATES.dev); def.playbooks.find(p => p.file === 'take.md')!.body = 'mine\n';
  r = answer(await send(BLAIR, 'c-blair', { type: 'flowcfg.save', client_id: 's2', space: 'civic', base: 2, def, team: TEAM({ culture: 'Kinder.\n' }), source: src, head: read }));
  assert.deepEqual([r.type, r.code], ['error', 'changed_meanwhile']);
  assert.ok(r.detail.startsWith('hq/playbooks/dev/take.md (') && r.detail.endsWith(', Jordan)'), r.detail);
  assert.equal(gl.log().length, n);
  // the commit itself guards: a file changed between the editor's check and GitLab's write = GitLab's 400 = refused
  const git = gitlabGit(deps.gitlab!.fetch!, (await deps.store.getItem<StoredGitlab>('civic', 'GITLAB', 'conn'))!, P);
  const parent = gl.headSha();
  gl.outside({ 'hq/culture.md': 'raced\n' });
  await assert.rejects(git.commitFiles(P, 'main', parent, parent, [{ path: 'hq/culture.md', text: 'mine\n' }], 'x'), /ref_moved/);
  assert.equal(gl.head()['hq/culture.md'], 'raced\n', 'never forced');
  // the 5-min pass: someone connected and the head moved = read and pushed once
  sent.length = 0;
  assert.deepEqual(await pollGitlabFlowGit(deps), { civic: 'pushed' });
  assert.deepEqual(await pollGitlabFlowGit(deps), { civic: 'same' });
  assert.equal(sent.filter(s => s.to === 'c-mini' && s.f.type === 'flow.config').length, 1);
});

test('GitLab flow source: gates (a project of the space, admin), a missing branch, a delete of a file the previous version wrote', async () => {
  const { gl, send } = world();
  const save = async (who: any, c: string, base: number, source: any, team = TEAM()) =>
    answer(await send(who, c, { type: 'flowcfg.save', client_id: `s${base}`, space: 'civic', base, def: structuredClone(FLOW_TEMPLATES.dev), team, source, head: gl.headSha() }));
  assert.equal((await save(BLAIR, 'c-blair', 0, { ...src, repo: 'acme/other' })).code, 'bad_source');
  assert.equal((await save(SAM, 'c-sam', 0, src)).code, 'forbidden');
  const h = await send(BLAIR, 'c-blair', { type: 'flowcfg.head', client_id: 'h', space: 'civic', source: { ...src, branch: 'nope' } });
  assert.deepEqual(h.map(f => [f.type, f.head, f.error]), [['flowcfg.git', null, 'git_not_found']]);
  assert.equal((await save(BLAIR, 'c-blair', 0, src)).type, 'flowcfg.saved');
  assert.ok('hq/culture.md' in gl.head());
  const r = await save(BLAIR, 'c-blair', 1, src, TEAM({ culture: '' }));
  assert.equal(r.type, 'flowcfg.saved', r.code);
  assert.ok(!('hq/culture.md' in gl.head()), 'deleted with GitLab\'s delete action');
});

test('team hub: a GitLab flow source and a GitLab memory import are queued (the GitHub Lambda runs them without the App)', async () => {
  const { deps, jobs, send, gl } = world({ queued: true });
  await send(BLAIR, 'c-blair', { type: 'flowcfg.head', client_id: 'h', space: 'civic', source: src });
  await send(BLAIR, 'c-blair', { type: 'memory.import', client_id: 'i', space: 'civic', repo: P.toUpperCase() });
  assert.deepEqual(jobs.map(j => [j.kind, j.kind === 'memimport' ? j.repo : j.source.repo]), [['flowgit', P], ['memimport', P]], 'the connected spelling');
  assert.equal(await flowGitRead(deps, jobs[0]), 'head');
  assert.equal((await memoryImport(deps, jobs[1])).result, 'imported');
  assert.equal(await flowCommit(deps, { kind: 'flowcommit', space: 'civic', by: 'blair', conn: 'c', client_id: 'x', base: 0, head: gl.headSha(), def: structuredClone(FLOW_TEMPLATES.dev), team: TEAM(), source: src }), 'done');
});

test('memory import from a GitLab project (standalone): memory/shared and memory/agents published once, idempotent, a GitLab failure answered', async () => {
  const { ms, gl, send } = world();
  let r = (await send(BLAIR, 'c-blair', { type: 'memory.import', client_id: 'i1', space: 'civic', repo: P })).find(f => f.type === 'memory.imported') as any;
  assert.deepEqual([r.added, r.existing, r.failed, r.sha], [2, 0, [], gl.headSha()]);
  const live = ms.memory.civic ?? Object.values(ms.memory).flat();
  assert.ok(JSON.stringify(live).includes('Learned B.') && JSON.stringify(live).includes(`${P}:memory/shared/a.md`));
  gl.outside({ 'memory/shared/c.md': 'New C.\n' });
  r = (await send(BLAIR, 'c-blair', { type: 'memory.import', client_id: 'i2', space: 'civic', repo: P })).find(f => f.type === 'memory.imported') as any;
  assert.deepEqual([r.added, r.existing], [1, 2]);
  assert.equal((await send(SAM, 'c-sam', { type: 'memory.import', client_id: 'i3', space: 'civic', repo: P })).find(f => f.type === 'error')?.code, 'forbidden');
  assert.equal((await send(BLAIR, 'c-blair', { type: 'memory.import', client_id: 'i4', space: 'civic', repo: 'acme/other' })).find(f => f.type === 'error')?.code, 'repo_not_attached');
  // the token revoked: answered, nothing written
  await ms.store.putItem('civic', 'GITLAB', { ...(await ms.store.getItem<StoredGitlab>('civic', 'GITLAB', 'conn'))!, token: 'glpat-revokedrevokedrevoked', version: 2 } as StoredGitlab, 1);
  const before = JSON.stringify(ms.memory);
  r = (await send(BLAIR, 'c-blair', { type: 'memory.import', client_id: 'i5', space: 'civic', repo: P })).find(f => f.type === 'memory.imported') as any;
  assert.equal(r.error, 'gitlab_token');
  assert.equal(JSON.stringify(ms.memory), before);
});
