import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { pollGitlabSpace } from '../src/gitlabboard.ts';
import { assignGitlab, assignLabel, assignedAgent } from '../src/glassign.ts';
import { handle, type Deps } from '../src/router.ts';
import type { StoredGitlab } from '../src/gitlab.ts';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-assign-0001';
const P = 'acme/app';
const LISTS = ['status::todo', 'status::doing'];
const BLAIR = { kind: 'human' as const, id: 'blair' };

/** gitlab.com project 42: board, labels (POST creates one, 409 when it exists), issues (PUT add/remove); records the writes. */
function fakeGitlab(initial: string[]) {
  const writes: { method: string; path: string; body: any }[] = [];
  const labels = initial.map(name => ({ name, color: '#6699cc', description: '' }));
  const issues: any[] = [];
  const iso = (m: number) => new Date(NOW - 3600_000 + m * 60_000).toISOString();
  const add = (iid: number, ls: string[]) => issues.push({ iid, title: `Issue ${iid}`, state: 'opened', labels: ls.map(n => ({ name: n, color: '#6699cc' })), author: { username: 'Lead' },
    description: 'Body', created_at: iso(1), updated_at: iso(1), merge_requests_count: 0, assignees: [], web_url: `https://gitlab.com/${P}/-/issues/${iid}` });
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as any).Authorization, `Bearer ${TOKEN}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const p = u.pathname.replace(/^\/api\/v4\/projects\/42/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method !== 'GET') writes.push({ method, path: p, body });
    if (p === '/boards') return json(200, [{ id: 7, lists: LISTS.map((n, i) => ({ position: i, label: { name: n, color: '#1f75cb' } })) }]);
    if (p === '/labels' && method === 'POST') {
      if (labels.some(l => l.name === body.name)) return json(409, { message: 'Label already exists' });
      labels.push({ name: body.name, color: body.color, description: body.description });
      return json(201, labels.at(-1));
    }
    if (p === '/labels') return json(200, labels);
    if (p === '/issues') return json(200, issues.filter(i => i.state === u.searchParams.get('state')));
    if (p === '/merge_requests') return json(200, []);
    if (p === '/members/all') return json(200, [{ username: 'Lead', access_level: 40, state: 'active' }]);
    if (/^\/issues\/\d+\/(notes|related_merge_requests|closed_by)$/.test(p)) return json(200, []);
    const m = /^\/issues\/(\d+)$/.exec(p);
    if (m) {
      const i = issues.find(x => x.iid === Number(m[1]));
      if (!i) return json(404, {});
      if (method === 'PUT') {
        const rm = String(body.remove_labels ?? '').split(',').filter(Boolean), ad = String(body.add_labels ?? '').split(',').filter(Boolean);
        // GitLab creates an unknown label on add: the test fails if the hub ever relies on it.
        assert.ok(ad.every(n => labels.some(l => l.name === n)), `label added without existing on the project: ${ad}`);
        i.labels = [...i.labels.filter((l: any) => !rm.includes(l.name)), ...ad.filter(n => !i.labels.some((l: any) => l.name === n)).map(n => ({ name: n, color: '#1d76db' }))];
        i.updated_at = iso(40);
      }
      return json(200, i);
    }
    return json(404, {});
  }) as typeof fetch;
  return { f, writes, labels, issues, add };
}

function world(initial: string[], queued = false) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], defaultAgent: 'gaston', agents: ['gaston', 'kevin'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1, driver: 'board', gitlab: true } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston', 'kevin'] } as any;
  const conn: StoredGitlab = { id: 'conn', version: 1, base: 'https://gitlab.com', token: TOKEN,
    status: { base: 'https://gitlab.com', kind: 'project', name: 't', user: 'project_42_bot_x', scopes: ['api'], expiresAt: null, rotatedAt: null,
      repos: [{ path: P, id: 42, url: `https://gitlab.com/${P}`, level: 40 }], at: NOW, by: 'blair' } };
  ms.store.putItem('civic', 'GITLAB', conn, null);
  const gl = fakeGitlab(initial);
  let n = 0;
  const sent: { to: string; f: any }[] = [];
  const jobs: any[] = [];
  const deps = { store: ms.store, sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true } }, now: () => NOW, newId: () => `id${String(++n).padStart(4, '0')}`,
    gitlab: { fetch: gl.f }, ...(queued ? { queueGithub: async (j: any) => { jobs.push(j) } } : {}) } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === conn).map(s => s.f); };
  const issueThread = (iid: number) => Object.values(ms.threads).find((t: any) => t.issue?.number === iid) as any;
  const lines = (id: string) => ms.msgs.filter((m: any) => m.thread === id && m.author.id === 'briefling').map((m: any) => m.text);
  return { ms, deps, gl, jobs, send, issueThread, lines };
}

test('assignLabel: the project\'s own label in either form, else a new one in the form the project uses', () => {
  assert.deepEqual(assignLabel(['bug', 'dev::kevin'], 'kevin'), { name: 'dev::kevin', create: false });
  assert.deepEqual(assignLabel(['dev:kevin'], 'kevin'), { name: 'dev:kevin', create: false });
  assert.deepEqual(assignLabel(['dev::gaston', 'bug'], 'kevin'), { name: 'dev::kevin', create: true });
  assert.deepEqual(assignLabel(['dev:gaston'], 'kevin'), { name: 'dev:kevin', create: true });
  assert.deepEqual(assignLabel(['status::todo'], 'kevin'), { name: 'dev:kevin', create: true });
  assert.deepEqual([assignedAgent('dev::Kevin'), assignedAgent('dev:kevin'), assignedAgent('devx:kevin'), assignedAgent('dev:::kevin')], ['kevin', 'kevin', null, null]);
});

test('Assign to: the hub creates the missing label on the project (explicit POST), sets it, removes the other assignment, a line names the human', async () => {
  const w = world(['status::todo', 'status::doing', 'bug', 'dev::gaston']);
  w.gl.add(6, ['status::todo', 'dev::gaston', 'bug']);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(6);
  assert.equal(t.owner, 'gaston');
  await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a1', thread: t.id, agent: 'kevin' });
  const writes = w.gl.writes.map(x => `${x.method} ${x.path} ${JSON.stringify(x.body)}`);
  assert.deepEqual(writes, [
    'POST /labels {"name":"dev::kevin","color":"#1d76db","description":"Assigned to the agent kevin (briefling)"}',
    'PUT /issues/6 {"add_labels":"dev::kevin","remove_labels":"dev::gaston"}',
  ]);
  const th = w.issueThread(6);
  assert.deepEqual([th.owner, th.board.column, th.board.labels], ['kevin', 'status::todo', ['bug', 'dev::kevin']]);
  assert.equal(w.lines(t.id).at(-1), `Blair assigned the issue to Kevin (\`dev::kevin\`, label created on ${P}).`);
  assert.ok(!JSON.stringify([w.ms.threads, w.ms.msgs]).includes(TOKEN));
  // Already the only one assigned: refused, nothing written.
  const [e] = await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a2', thread: t.id, agent: 'kevin' });
  assert.equal(e.code, 'already_done');
  // Back to gaston: his label exists, no creation.
  w.gl.writes.length = 0;
  await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a3', thread: t.id, agent: 'gaston' });
  assert.deepEqual(w.gl.writes.map(x => x.method), ['PUT']);
  assert.equal(w.lines(t.id).at(-1), 'Blair assigned the issue to Gaston (`dev::gaston`).');
  assert.equal(w.issueThread(6).owner, 'gaston');
});

test('Assign to: a redelivered job does nothing; a run after the label was created goes on without creating it twice', async () => {
  const w = world(['status::todo']);
  w.gl.add(1, ['status::todo']);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(1);
  const job = { kind: 'glassign' as const, id: 'j1', thread: t.id, agent: 'kevin', by: 'blair' };
  assert.equal(await assignGitlab(w.deps, job), 'done');
  assert.equal(await assignGitlab(w.deps, job), 'duplicate');
  assert.equal(w.gl.labels.filter(l => l.name === 'dev:kevin').length, 1);
  // A job whose label POST already happened (crash before the line): 409, then the update, same issue.
  w.ms.threads[t.id].board.labels = [];
  w.gl.labels.splice(w.gl.labels.findIndex(l => l.name === 'dev:kevin'), 1);
  w.gl.labels.push({ name: 'dev:kevin', color: '#1d76db', description: '' });
  const n = w.gl.writes.length;
  assert.equal(await assignGitlab(w.deps, { ...job, id: 'j2' }), 'done');
  assert.deepEqual(w.gl.writes.slice(n).map(x => x.method), ['PUT']); // the label is on the project: no POST
  assert.deepEqual(w.gl.issues[0].labels.map((l: any) => l.name), ['status::todo', 'dev:kevin']);
});

test('Assign to: refused to an untrusted member, an unknown or backstage agent, a GitHub thread; queued as glassign on the team hub', async () => {
  const w = world(['status::todo'], true);
  w.gl.add(1, ['status::todo']);
  await pollGitlabSpace(w.deps, 'civic', true);
  const t = w.issueThread(1);
  assert.equal((await w.send({ kind: 'human', id: 'sam' }, 'c-sam', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'kevin' }))[0].code, 'forbidden');
  assert.equal((await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'nobody' }))[0].code, 'bad_agent');
  assert.equal((await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'Bad Name' }))[0].code, 'bad_agent');
  w.ms.spaces.civic = { ...w.ms.spaces.civic, memoryAgent: 'kevin', memoryHidden: true } as any;
  assert.equal((await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'kevin' }))[0].code, 'bad_agent');
  w.ms.spaces.civic = { ...w.ms.spaces.civic, memoryHidden: false } as any;
  await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'kevin' });
  assert.deepEqual(w.jobs.map(j => [j.kind, j.agent, j.by]), [['glassign', 'kevin', 'blair']]);
  assert.equal(w.gl.writes.length, 0);
  w.ms.threads[t.id].board.forge = 'github';
  assert.ok(['not_gitlab', 'no_issue'].includes((await w.send(BLAIR, 'c-blair', { type: 'assign.set', client_id: 'a', thread: t.id, agent: 'kevin' }))[0].code));
});
