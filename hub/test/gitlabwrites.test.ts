import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { pollGitlabSpace } from '../src/gitlabboard.ts';
import { labelChange, boardLabels, labelGitlab, createGitlabIssue } from '../src/gitlabwrites.ts';
import { handle, type Deps } from '../src/router.ts';
import type { StoredGitlab } from '../src/gitlab.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-...6789';
const P = 'acme/sub/app';
const LISTS = ['status::todo', 'status::doing'];
const L = (name: string, color = '#1f75cb') => ({ name, color });
const iso = (min: number) => new Date(NOW - 3600_000 + min * 60_000).toISOString();
const BLAIR = { kind: 'human' as const, id: 'blair' };

/** A fake gitlab.com project 42: board, labels, issues; records the writes (PUT / POST with their body). */
function fakeGitlab() {
  const writes: { method: string; path: string; body: any }[] = [];
  const issues: any[] = [];
  const labels = [L('status::todo'), L('status::doing'), L('bug', '#dc143c'), L('dev::gideon', '#6699cc')].map(l => ({ ...l, description: `about ${l.name}` }));
  let fail = 0;
  const add = (iid: number, ls: any[] = [L('status::todo')]) => issues.push({ iid, title: `Issue ${iid}`, state: 'opened', labels: ls, author: { username: 'Lead' },
    description: `Body of ${iid}`, created_at: iso(1), updated_at: iso(1), merge_requests_count: 0, assignees: [], web_url: `https://gitlab.com/${P}/-/issues/${iid}` });
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const p = u.pathname.replace(/^\/api\/v4\/projects\/42/, '');
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      writes.push({ method, path: p, body: init.body ? JSON.parse(String(init.body)) : null });
      if (fail) return json(fail, {});
    }
    if (p === '/boards') return json(200, [{ id: 7, name: 'Dev', lists: LISTS.map((n, i) => ({ position: i, label: L(n) })) }]);
    if (p === '/labels') return json(200, labels);
    if (p === '/issues' && method === 'POST') {
      const b = JSON.parse(String(init.body));
      const iid = issues.length + 1;
      issues.push({ iid, title: b.title, state: 'opened', labels: [], author: { username: 'project_42_bot_x' }, description: b.description,
        created_at: iso(30), updated_at: iso(30), merge_requests_count: 0, assignees: [], web_url: `https://gitlab.com/${P}/-/issues/${iid}` });
      return json(201, issues.at(-1));
    }
    if (p === '/issues') { const st = u.searchParams.get('state'); return json(200, issues.filter(i => i.state === st)); }
    if (p === '/merge_requests') return json(200, []);
    if (p === '/members/all') return json(200, [{ username: 'Lead', access_level: 40, state: 'active' }]);
    let m = /^\/issues\/(\d+)\/(notes|related_merge_requests)$/.exec(p);
    if (m) return json(200, []);
    m = /^\/issues\/(\d+)$/.exec(p);
    if (m) {
      const i = issues.find(x => x.iid === Number(m![1]));
      if (!i) return json(404, {});
      if (method === 'PUT') {
        const b = JSON.parse(String(init.body));
        const rm = String(b.remove_labels ?? '').split(',').filter(Boolean), ad = String(b.add_labels ?? '').split(',').filter(Boolean);
        i.labels = [...i.labels.filter((l: any) => !rm.includes(l.name)), ...ad.filter(n => !i.labels.some((l: any) => l.name === n)).map(n => labels.find(l => l.name === n) ?? L(n))];
        i.updated_at = iso(40);
      }
      return json(200, i);
    }
    return json(404, {});
  }) as typeof fetch;
  return { f, writes, issues, add, setFail: (s: number) => { fail = s } };
}

function world(queued = false) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gaston', agents: ['gaston', 'gideon'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1, driver: 'board', gitlab: true } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston', 'gideon'] } as any;
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'project', name: 't', user: 'project_42_bot_x', scopes: ['api'], expiresAt: null, rotatedAt: null,
      repos: [{ path: P, id: 42, url: `https://gitlab.com/${P}`, level: 40 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab();
  let n = 0;
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true } }, now: () => NOW, newId: () => `id${String(++n).padStart(4, '0')}`,
    gitlab: { fetch: gl.f }, ...(queued ? { queueGithub: async (j: any) => { jobs.push(j) } } : {}) } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === conn).map(s => s.f); };
  const issueThread = (iid: number) => Object.values(ms.threads).find((t: any) => t.issue?.number === iid) as any;
  return { ms, deps, gl, sent, jobs, send, issueThread };
}

test('labelChange: a list label is the column (the other list labels go in the same update); a plain label alone', () => {
  assert.deepEqual(labelChange(LISTS, ['status::todo', 'bug'], 'status::doing', true), { add: ['status::doing'], remove: ['status::todo'], column: true });
  assert.deepEqual(labelChange(LISTS, ['status::todo', 'status::doing'], 'status::doing', true), { add: ['status::doing'], remove: ['status::todo'], column: true });
  assert.deepEqual(labelChange(LISTS, ['status::todo'], 'bug', true), { add: ['bug'], remove: [], column: false });
  assert.deepEqual(labelChange(LISTS, ['status::todo'], 'status::todo', false), { add: [], remove: ['status::todo'], column: true });
  assert.deepEqual(boardLabels(LISTS, ['bug', 'status::doing'], new Map([['bug', 'dc143c']])), { column: 'status::doing', labels: ['bug'], labelColors: ['dc143c'] });
  assert.deepEqual(boardLabels(LISTS, ['x'], new Map()), { column: null, labels: ['x'] });
});

test('labels on a GitLab issue thread: picker with the lists apart, add / remove / move written by the hub with the token, a line names the human', async () => {
  const w = world();
  w.gl.add(1, [L('status::todo'), L('bug', '#dc143c')]);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(1);
  assert.deepEqual([t.board.forge, t.board.column, t.board.labels], ['gitlab', 'status::todo', ['bug']]);
  await w.ms.store.putSub('civic', { connId: 'c-blair', kind: 'human', principal: 'blair' } as any);
  // Picker: the project's labels, the board lists as columns.
  const [lab] = await w.send(BLAIR, 'c-blair', { type: 'labels.get', client_id: 'g1', thread: t.id });
  assert.deepEqual([lab.type, lab.columns, lab.labels.map((l: any) => l.name), lab.labels[0].color], ['labels', LISTS, ['bug', 'dev::gideon'], 'dc143c']);
  // Add a label (assignment): one PUT, the agent in charge follows.
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'label', label: 'dev::gideon', on: true });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'PUT', path: '/issues/1', body: { add_labels: 'dev::gideon' } });
  let th = w.issueThread(1);
  assert.deepEqual([th.board.labels, th.owner, th.board.column], [['bug', 'dev::gideon'], 'gideon', 'status::todo']);
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === t.id).at(-1)!.text, 'Blair added the label `dev::gideon`.');
  // Move the column: the target list label added and the other one removed, in ONE update.
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'label', label: 'status::doing', on: true });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'PUT', path: '/issues/1', body: { add_labels: 'status::doing', remove_labels: 'status::todo' } });
  th = w.issueThread(1);
  assert.deepEqual([th.board.column, th.board.labels], ['status::doing', ['bug', 'dev::gideon']]);
  const lines = w.ms.msgs.filter((m: any) => m.thread === t.id && m.author.id === 'briefling').map((m: any) => m.text);
  assert.equal(lines.at(-1), 'Blair moved the issue to the column `status::doing`.');
  // The current column counts as on the issue: already done.
  const [e] = await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'label', label: 'status::doing', on: true });
  assert.equal(e.code, 'already_done');
  // Remove a label.
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'label', label: 'bug', on: false });
  assert.deepEqual(w.gl.writes.at(-1), { method: 'PUT', path: '/issues/1', body: { remove_labels: 'bug' } });
  assert.deepEqual(w.issueThread(1).board.labels, ['dev::gideon']);
  // The Board read again with the new column; the token in no frame nor message.
  const snap = w.sent.find(s => s.f.event === 'github.updated')?.f.data ?? (await w.ms.store.getItem<any>('civic', 'GITLAB', 'board'))!.snap;
  assert.equal(snap.items.find((i: any) => i.number === 1).status, 'status::doing');
  assert.ok(!JSON.stringify([w.sent, w.ms.threads, w.ms.msgs]).includes(TOKEN));
});

test('labels on GitLab: refused to an untrusted member; an unknown label is not created; GitLab failures are a line, never retried; a redelivery does nothing', async () => {
  const w = world();
  w.gl.add(1);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(1);
  const [e] = await w.send({ kind: 'human', id: 'sam' }, 'c-sam', { type: 'action', thread: t.id, kind: 'label', label: 'bug', on: true });
  assert.equal(e.code, 'forbidden');
  const job = { kind: 'gllabel' as const, id: 'j1', thread: t.id, label: 'nope', on: true, by: 'blair' };
  assert.equal(await labelGitlab(w.deps, job), 'failed');
  assert.equal(w.gl.writes.length, 0, 'GitLab would create it: never sent');
  assert.match(w.ms.msgs.find((m: any) => m.id === 'j1')!.text, /has no such label/);
  assert.equal(await labelGitlab(w.deps, job), 'duplicate');
  w.gl.setFail(403);
  assert.equal(await labelGitlab(w.deps, { ...job, id: 'j2', label: 'bug' }), 'failed');
  assert.match(w.ms.msgs.find((m: any) => m.id === 'j2')!.text, /can only read \(it needs the api scope\)/);
  assert.deepEqual(w.issueThread(1).board.labels, [], 'board unchanged');
});

test('team hub: GitLab writes are queued as gl* jobs (no GitHub App needed), nothing written by the Message Lambda', async () => {
  const w = world(true);
  w.gl.add(1);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(1);
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: t.id, kind: 'label', label: 'bug', on: true });
  await w.send(BLAIR, 'c-blair', { type: 'labels.get', client_id: 'g', thread: t.id });
  assert.deepEqual(w.jobs.map(j => j.kind), ['gllabel', 'gllabels']);
  assert.equal(w.gl.writes.length, 0);
});

test('propose_issue on a GitLab board: the connected projects are the repos; the approved card creates the issue (no label), opens its thread, names the human; a redelivery creates nothing', async () => {
  const w = world(true);
  // The agent's context lists the GitLab projects.
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', text: 'turn this into an issue' });
  const dv = w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')!.f;
  assert.deepEqual(dv.context.repos, [P]);
  const src = dv.thread;
  // The card (as issue.propose writes it), then a lead's click.
  w.ms.msgs.push({ id: 'card1', thread: src, author: { kind: 'system', id: 'briefling' }, type: 'issue', text: 'Create this issue?', at: NOW, rev: 0,
    newIssue: { repo: P, title: 'Export CSV', body: 'What is expected <!-- x -->', by: 'gaston', status: 'open' } } as any);
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: src, kind: 'create_issue', msg: 'card1' });
  const job = w.jobs.at(-1) as any;
  assert.deepEqual(job, { kind: 'glnewissue', thread: src, msg: 'card1', by: 'blair' });
  assert.equal(await createGitlabIssue(w.deps, job as any), 'done');
  // Default flow v0 on lists todo/doing: first state backlog = GitLab's « Open » (no list label), nobody acts there.
  assert.deepEqual(w.gl.writes, [{ method: 'POST', path: '/issues', body: { title: 'Export CSV', description: 'What is expected &lt;!-- x -->\n\n<!-- briefling:approved-by=blair -->' } }]);
  const card = w.ms.msgs.find((m: any) => m.id === 'card1') as any;
  const th = w.issueThread(1);
  assert.deepEqual([card.newIssue.status, card.newIssue.number, card.newIssue.thread], ['done', 1, th.id]);
  assert.deepEqual([th.issue.repo, th.board.forge, th.board.column, th.title], [P, 'gitlab', null, 'Export CSV']);
  const msgs = w.ms.msgs.filter((m: any) => m.thread === th.id) as any[];
  assert.deepEqual([msgs[0].type, msgs[0].gh.forge, msgs[0].gh.login], ['github', 'gitlab', 'project_42_bot_x']);
  assert.match(msgs.at(-1).text, /^Blair created this issue from ".*", proposed by Gaston\. Nobody acts on « Backlog »/);
  // SQS redelivers: the card is no longer pending, nothing more on GitLab.
  assert.equal(await createGitlabIssue(w.deps, job as any), 'refused');
  assert.equal(w.gl.writes.length, 1);
  // The next board pass binds the issue to the same thread (no second one).
  await pollGitlabSpace(w.deps, 'civic', true);
  assert.equal(Object.values(w.ms.threads).filter((t: any) => t.issue).length, 1);
  // A repo that is not a connected project is refused at the click.
  w.ms.msgs.push({ id: 'card2', thread: src, author: { kind: 'system', id: 'briefling' }, type: 'issue', text: 'Create this issue?', at: NOW, rev: 0,
    newIssue: { repo: 'other/repo', title: 'X', body: '', by: 'gaston', status: 'open' } } as any);
  const [e] = await w.send(BLAIR, 'c-blair', { type: 'action', thread: src, kind: 'create_issue', msg: 'card2' });
  assert.equal(e.code, 'repo_not_attached');
});

test('approved GitLab card in a saved flow: the issue starts in the first state\'s list, labelled for the online agent of the role acting there', async () => {
  const w = world();
  const def = { name: 'f', states: [{ key: 'ready', column: 'Status::Todo' }, { key: 'doing', column: 'status::doing' }],
    roles: [{ name: 'dev', assign: 'label', color: '', on: { ready: ['assigned'] }, playbooks: { assigned: 'take.md' } }], kinds: [], playbooks: [] };
  const team = { agents: [{ name: 'gaston', roles: ['dev'], identity: '', limits: {}, sheet: '' }, { name: 'gideon', roles: ['dev'], identity: '', limits: {}, sheet: '' }],
    trusted_authors: [], trusted_bots: [], culture: '' };
  await w.ms.store.putFlowVersion('civic', { version: 1, by: 'blair', at: NOW, sha: 'x', def, team } as any);
  // gideon is the only one online (an instance in the space serves it): it gets the label, the project's own form.
  w.ms.instances.solo = { id: 'solo', spaces: ['civic'], agents: ['gideon'] } as any;
  await w.ms.store.putSub('civic', { connId: 'c-solo', kind: 'instance', principal: 'solo' } as any);
  w.ms.threads.src = { id: 'src', space: 'civic', title: 'Talk', owner: 'gaston', kind: 'topic', version: 1, facts: {} } as any;
  w.ms.msgs.push({ id: 'c', thread: 'src', author: { kind: 'system', id: 'briefling' }, type: 'issue', text: 'Create this issue?', at: NOW, rev: 0,
    newIssue: { repo: P, title: 'T', body: 'B', by: 'gaston', status: 'pending', approver: 'blair', claimed: false } } as any);
  assert.equal(await createGitlabIssue(w.deps, { kind: 'glnewissue', thread: 'src', msg: 'c', by: 'blair' }), 'done');
  assert.deepEqual(w.gl.writes, [{ method: 'POST', path: '/issues', body: { title: 'T', description: 'B\n\n<!-- briefling:approved-by=blair -->', labels: 'status::todo,dev::gideon' } }]);
  const th = w.issueThread(1);
  assert.match((w.ms.msgs.filter((m: any) => m.thread === th.id).at(-1) as any).text, /It starts in « status::todo » assigned to gideon \(dev::gideon\)\.$/);
  // Nobody online: the first of the team; its label is missing, so the hub creates it explicitly first.
  await w.ms.store.deleteSub('civic', 'c-solo');
  w.ms.msgs.push({ id: 'c2', thread: 'src', author: { kind: 'system', id: 'briefling' }, type: 'issue', text: 'Create this issue?', at: NOW, rev: 0,
    newIssue: { repo: P, title: 'T2', body: 'B', by: 'gaston', status: 'pending', approver: 'blair', claimed: false } } as any);
  w.gl.writes.length = 0;
  assert.equal(await createGitlabIssue(w.deps, { kind: 'glnewissue', thread: 'src', msg: 'c2', by: 'blair' }), 'done');
  assert.deepEqual(w.gl.writes.map((x: any) => [x.path, x.body.name ?? x.body.labels]), [['/labels', 'dev::gaston'], ['/issues', 'status::todo,dev::gaston']]);
});

test('approved GitLab card: a GitLab failure is shown on the card (retry allowed, no number)', async () => {
  const w = world();
  w.ms.threads.src = { id: 'src', space: 'civic', title: 'Talk', owner: 'gaston', kind: 'topic', version: 1, facts: {} } as any;
  w.ms.msgs.push({ id: 'c', thread: 'src', author: { kind: 'system', id: 'briefling' }, type: 'issue', text: 'Create this issue?', at: NOW, rev: 0,
    newIssue: { repo: P, title: 'T', body: 'B', by: 'gaston', status: 'pending', approver: 'blair', claimed: false } } as any);
  w.gl.setFail(500);
  assert.equal(await createGitlabIssue(w.deps, { kind: 'glnewissue', thread: 'src', msg: 'c', by: 'blair' }), 'failed');
  const p = (w.ms.msgs.find((m: any) => m.id === 'c') as any).newIssue;
  assert.deepEqual([p.status, p.error, p.number, p.claimed], ['failed', 'gitlab', undefined, false]);
});
