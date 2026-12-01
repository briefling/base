import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { pollGitlabSpace } from '../src/gitlabboard.ts';
import { glMergeBlock, gitlabMerge } from '../src/gitlabmerge.ts';
import { mapGitlabStatuses, pollGitlabCi } from '../src/gitlabci.ts';
import { handle, type Deps } from '../src/router.ts';
import type { StoredGitlab } from '../src/gitlab.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-abcdefghij0123456789';
const P = 'acme/sub/app';
const SHA = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
const LISTS = ['status::todo', 'To merge'];
const L = (name: string, color = '#1f75cb') => ({ name, color });
const iso = (min: number) => new Date(NOW - 3600_000 + min * 60_000).toISOString();
const BLAIR = { kind: 'human' as const, id: 'blair' };
const MINI = { kind: 'instance' as const, id: 'mini' };

/** A fake gitlab.com project 42: one issue in « To merge », the MRs closing it, the jobs of commits; records the writes. */
function fakeGitlab() {
  const writes: { method: string; path: string; body: any }[] = [];
  const issue = { iid: 1, title: 'Export', state: 'opened', labels: [L('To merge')], author: { username: 'Lead' }, description: 'd', created_at: iso(1), updated_at: iso(1),
    merge_requests_count: 1, assignees: [], web_url: `https://gitlab.com/${P}/-/issues/1` };
  const mr: any = { iid: 3, project_id: 42, source_project_id: 42, target_project_id: 42, title: 'Export CSV', state: 'opened', draft: false, detailed_merge_status: 'mergeable',
    sha: SHA, source_branch: 'feat/export', target_branch: 'main', head_pipeline: { sha: SHA, status: 'success' }, web_url: `https://gitlab.com/${P}/-/merge_requests/3` };
  const closing: any[] = [mr];
  const statuses: Record<string, any[] | number> = {};
  let mergeStatus = 200;
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const p = u.pathname.replace(/^\/api\/v4\/projects\/42/, '');
    const method = init.method ?? 'GET';
    if (method !== 'GET') writes.push({ method, path: decodeURIComponent(p), body: init.body ? JSON.parse(String(init.body)) : null });
    if (p === '') return json(200, { id: 42, default_branch: 'main', squash_option: 'default_off' });
    if (p === '/boards') return json(200, [{ id: 7, name: 'Dev', lists: LISTS.map((n, i) => ({ position: i, label: L(n) })) }]);
    if (p === '/issues') return json(200, u.searchParams.get('state') === 'opened' ? [issue].filter(i => i.state === 'opened') : [issue].filter(i => i.state === 'closed'));
    if (p === '/merge_requests') return json(200, []);
    if (p === '/members/all') return json(200, [{ username: 'Lead', access_level: 40, state: 'active' }]);
    if (p === '/issues/1/closed_by') return json(200, closing);
    if (/^\/issues\/1\/(notes|related_merge_requests)$/.test(p)) return json(200, []);
    if (p === '/issues/1') return json(200, issue);
    if (p === '/merge_requests/3') return json(200, mr);
    if (p === '/merge_requests/3/merge') {
      if (mergeStatus !== 200) return json(mergeStatus, { message: 'no' });
      const b = JSON.parse(String(init.body));
      if (b.sha !== mr.sha) return json(409, { message: 'SHA does not match HEAD of source branch' });
      mr.state = 'merged'; issue.state = 'closed'; issue.updated_at = iso(50);
      return json(200, mr);
    }
    if (/^\/repository\/branches\//.test(p)) return new Response(null, { status: 204 }) as any;
    const m = /^\/repository\/commits\/([0-9a-f]{40})\/statuses$/.exec(p);
    if (m) { const s = statuses[m[1]]; return typeof s === 'number' ? json(s, {}) : s ? json(200, s) : json(404, {}); }
    return json(404, {});
  }) as typeof fetch;
  return { f, writes, issue, mr, closing, statuses, setMerge: (s: number) => { mergeStatus = s } };
}

function world(queued = false) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gaston', agents: ['gaston'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1, driver: 'board', gitlab: true, ci: true } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston'] } as any;
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'project', name: 't', user: 'project_42_bot_x', scopes: ['api'], expiresAt: null, rotatedAt: null,
      repos: [{ path: P, id: 42, url: `https://gitlab.com/${P}`, level: 40 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab();
  let n = 0;
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true } }, now: () => NOW, newId: () => `id${String(++n).padStart(4, '0')}`,
    gitlab: { fetch: gl.f }, sleep: async () => {}, ...(queued ? { queueGithub: async (j: any) => { jobs.push(j) } } : {}) } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === conn).map(s => s.f); };
  const issueThread = () => Object.values(ms.threads).find((t: any) => t.issue?.number === 1) as any;
  const lines = (thread: string) => ms.msgs.filter((m: any) => m.thread === thread && m.author.id === 'briefling').map((m: any) => m.text);
  return { ms, deps, gl, sent, jobs, send, issueThread, lines };
}

test('glMergeBlock: GitLab merge status and head pipeline in the Merge button vocabulary', () => {
  const ok = { state: 'opened', draft: false, status: 'mergeable', target: 'main', defaultBranch: 'main', pipeline: 'success' };
  assert.equal(glMergeBlock(ok), null);
  assert.equal(glMergeBlock({ ...ok, pipeline: null }), null, 'no pipeline: nothing to wait for');
  assert.equal(glMergeBlock({ ...ok, pipeline: 'running' }), 'checks');
  assert.equal(glMergeBlock({ ...ok, pipeline: 'failed' }), 'checks');
  assert.equal(glMergeBlock({ ...ok, status: 'ci_still_running' }), 'checks');
  assert.equal(glMergeBlock({ ...ok, status: 'conflict' }), 'conflict');
  assert.equal(glMergeBlock({ ...ok, status: 'need_rebase' }), 'behind');
  assert.equal(glMergeBlock({ ...ok, status: 'checking' }), 'unknown');
  assert.equal(glMergeBlock({ ...ok, status: 'not_approved' }), 'blocked', 'any other GitLab reason blocks');
  assert.equal(glMergeBlock({ ...ok, draft: true }), 'draft');
  assert.equal(glMergeBlock({ ...ok, target: 'dev' }), 'base');
  assert.equal(glMergeBlock({ ...ok, state: 'merged' }), 'merged');
  assert.equal(glMergeBlock({ ...ok, state: 'closed' }), 'closed');
});

test('GitLab Merge button: the MR closing the issue, merged at the sha shown, source branch deleted, a line names the human, the issue leaves « To merge »', async () => {
  const w = world();
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread();
  assert.deepEqual([t.board.forge, t.board.column], ['gitlab', 'To merge']);
  const [info] = await w.send(BLAIR, 'c-blair', { type: 'merge.get', client_id: 'm1', thread: t.id });
  assert.deepEqual(info.merge, { pr: { repo: P, number: 3, title: 'Export CSV', url: `https://gitlab.com/${P}/-/merge_requests/3`, sha: SHA }, prs: 1, blocked: null });
  // Untrusted member: refused at the router.
  const [e] = await w.send({ kind: 'human', id: 'sam' }, 'c-sam', { type: 'action', thread: t.id, kind: 'merge', client_id: 'x', repo: P, number: 3, sha: SHA });
  assert.equal(e.code, 'forbidden');
  const out = await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'merge', client_id: 'm2', repo: P, number: 3, sha: SHA });
  const merge = w.gl.writes.find(x => x.path.endsWith('/merge'))!;
  assert.deepEqual(merge, { method: 'PUT', path: '/merge_requests/3/merge', body: { sha: SHA, squash: true, squash_commit_message: 'Export CSV (!3)', should_remove_source_branch: false } });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'DELETE', path: '/repository/branches/feat/export', body: null });
  assert.equal(w.lines(t.id).at(-1), 'Blair merged acme/sub/app!3 (squash, `aaaaaaa`) and deleted the branch `feat/export`.');
  assert.equal(out.find((f: any) => f.type === 'merge').merge.blocked, 'merged');
  assert.equal(w.issueThread().board.state, 'CLOSED', 'board read again after the merge');
  assert.ok(!JSON.stringify([w.sent, w.ms.threads, w.ms.msgs]).includes(TOKEN));
});

test('GitLab merge: refused when the head moved (pinned sha), when the pipeline is not green, when two MRs close the issue; a redelivery does nothing', async () => {
  const w = world();
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread();
  const job = (id: string, sha = SHA) => ({ kind: 'glmerge' as const, id, thread: t.id, by: 'blair', conn: 'c-blair', client_id: id, repo: P, number: 3, sha });
  // Shown at SHA, a commit pushed since.
  w.gl.mr.sha = SHA2; w.gl.mr.head_pipeline = { sha: SHA2, status: 'success' };
  assert.equal(await gitlabMerge(w.deps, job('j1')), 'refused');
  assert.match(w.lines(t.id).at(-1)!, /^Merging acme\/sub\/app!3 was refused: a commit was pushed after you looked \(head now `bbbbbbb`\)/);
  assert.equal(await gitlabMerge(w.deps, job('j1')), 'duplicate');
  // GitLab itself says the head moved (409 on the pinned sha).
  w.gl.mr.sha = SHA;
  const real = w.gl.mr;
  w.gl.setMerge(409);
  assert.equal(await gitlabMerge(w.deps, job('j2')), 'refused');
  assert.match(w.lines(t.id).at(-1)!, /a commit was pushed after you looked/);
  // A protected branch the token's role may not merge into: GitLab's merge API answers 401 although the token works.
  w.gl.setMerge(401);
  assert.equal(await gitlabMerge(w.deps, job('j2b')), 'failed');
  assert.match(w.lines(t.id).at(-1)!, /may not merge here \(it needs the api scope and a role allowed to merge/);
  w.gl.setMerge(200);
  real.head_pipeline = { sha: SHA, status: 'running' };
  assert.equal(await gitlabMerge(w.deps, job('j3')), 'refused');
  assert.match(w.lines(t.id).at(-1)!, /its pipeline is not green/);
  real.head_pipeline = { sha: SHA, status: 'success' };
  w.gl.closing.push({ ...real, iid: 4 });
  assert.equal(await gitlabMerge(w.deps, job('j4')), 'refused');
  assert.match(w.lines(t.id).at(-1)!, /no longer the only open merge request/);
  assert.equal(w.gl.writes.filter(x => x.path.endsWith('/merge')).length, 2, 'only the 409 and 401 attempts reached GitLab');
});

test('team hub: GitLab merge.get and merge are queued as glmergeinfo / glmerge (no GitHub App); a repo outside the connection is refused', async () => {
  const w = world(true);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread();
  await w.send(BLAIR, 'c-blair', { type: 'merge.get', client_id: 'g', thread: t.id });
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'merge', client_id: 'm', repo: P, number: 3, sha: SHA });
  assert.deepEqual(w.jobs.map(j => j.kind), ['glmergeinfo', 'glmerge']);
  const [e] = await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'merge', client_id: 'm', repo: 'other/x', number: 3, sha: SHA });
  assert.equal(e.code, 'repo_not_attached');
  assert.equal(w.gl.writes.length, 0);
});

test('mapGitlabStatuses: jobs as checks; allowed failure neutral, manual skipped; job links only on the instance', () => {
  const cs = mapGitlabStatuses([
    { id: 1, name: 'test', status: 'failed', target_url: 'https://gitlab.com/acme/app/-/jobs/1' },
    { id: 2, name: 'test', status: 'success', target_url: 'https://gitlab.com/acme/app/-/jobs/2' },
    { id: 3, name: 'lint', status: 'failed', allow_failure: true, target_url: 'https://evil.example/x' },
    { id: 4, name: 'deploy', status: 'manual' }, { id: 5, name: 'e2e', status: 'running' },
  ], 'https://gitlab.com');
  assert.deepEqual(cs.map(c => [c.name, c.state, c.conclusion, c.url]), [
    ['test', 'COMPLETED', 'SUCCESS', 'https://gitlab.com/acme/app/-/jobs/2'], ['lint', 'COMPLETED', 'NEUTRAL', ''],
    ['deploy', 'COMPLETED', 'SKIPPED', ''], ['e2e', 'IN_PROGRESS', null, '']]);
});

test('GitLab CI follow-up: pushed_commits on a connected project is followed, its pipeline read with the space\'s token; red = pill + line with the GitLab commit page', async () => {
  const w = world();
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', text: 'fix the export' });
  const dv = w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')!.f;
  assert.deepEqual(dv.context.ci, [P], 'the agent is told the GitLab project is followed');
  const thread = dv.thread;
  await w.send(MINI, 'c-mini', { type: 'turn.started', thread, at: 10 });
  const [ack] = await w.send(MINI, 'c-mini', { type: 'ci.watch', client_id: 'w1', thread, commits: [{ repo: P, sha: SHA, branch: 'feat/export' }] });
  assert.equal(ack.type, 'ack');
  const [watch] = await w.ms.store.listCiWatches();
  assert.deepEqual([watch.repo, watch.forge], [P, 'gitlab']);
  assert.equal(w.ms.threads[thread].ci[0].verdict, 'running');
  // Still running: kept.
  w.gl.statuses[SHA] = [{ id: 1, name: 'test', status: 'running' }];
  assert.deepEqual(await pollGitlabCi(w.deps), { open: 1, ended: 0 });
  w.gl.statuses[SHA] = [{ id: 1, name: 'test', status: 'failed', target_url: 'https://gitlab.com/acme/sub/app/-/jobs/1' }, { id: 2, name: 'lint', status: 'success' }];
  assert.deepEqual(await pollGitlabCi(w.deps), { open: 0, ended: 1 });
  const pill = w.ms.threads[thread].ci[0];
  assert.deepEqual([pill.verdict, pill.n, pill.failed, pill.commit], ['red', 2, 1, `https://gitlab.com/${P}/-/commit/${SHA}`]);
  const line = w.ms.msgs.find((m: any) => m.thread === thread && m.author.id === 'ci') as any;
  assert.deepEqual([line.ci.verdict, line.ci.failed[0].name, line.ci.failed[0].url, line.ci.commit], ['red', 'test', 'https://gitlab.com/acme/sub/app/-/jobs/1', pill.commit]);
  assert.ok(!JSON.stringify([w.sent, w.ms.threads, w.ms.msgs]).includes(TOKEN));
});
