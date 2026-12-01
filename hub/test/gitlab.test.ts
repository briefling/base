import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { gitlab, gitlabConn, rotateGitlab, rotatePath, ROTATE_CRON, type StoredGitlab } from '../src/gitlab.ts';
import { fireSchedule } from '../src/fire.ts';
import { gitlabBase, gitlabKind, gitlabPath, gitlabPaths, rotateDue } from '../../protocol/gitlab.ts';
import type { Deps } from '../src/router.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-22T10:00:00Z');
const TOKEN = 'glpat-aaaaaaaaaaaaaaaaaaaa', NEW = 'glpat-bbbbbbbbbbbbbbbbbbbb';

/** A fake gitlab.com: tokens -> their record; projects readable by every live token. `calls` = method + path + token. */
function fakeGitlab() {
  const tokens: Record<string, { user: string; scopes: string[]; expires_at: string | null; active: boolean; bot: boolean }> = {
    [TOKEN]: { user: 'project_42_bot_abc', scopes: ['api'], expires_at: '2026-12-20', active: true, bot: true },
  };
  const projects: Record<string, any> = { 'acme/sub/app': { id: 42, path_with_namespace: 'acme/sub/app', web_url: 'https://gitlab.com/acme/sub/app', permissions: { project_access: { access_level: 40 } } } };
  const calls: string[] = [];
  const opts = { rotate: 'ok' as 'ok' | '403' | 'throw' | 'throwAfter', down: false, tls: false };
  let n = 0;
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url), tok = String((init.headers as any).Authorization).replace(/^Bearer /, ''), m = init.method ?? 'GET';
    calls.push(`${m} ${u.pathname} ${tok.slice(-4)}`);
    assert.equal(init.redirect, 'error');
    if (opts.tls) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('unable to get local issuer certificate'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' }) });
    if (opts.down) throw new TypeError('fetch failed');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const t = tokens[tok];
    if (!t || !t.active) return json(401, { message: '401 Unauthorized' });
    const p = u.pathname.replace(/^\/api\/v4/, '');
    if (p === '/personal_access_tokens/self') return json(200, { name: 'briefling', scopes: t.scopes, expires_at: t.expires_at, active: true, revoked: false });
    if (p === '/user') return json(200, { username: t.user, bot: t.bot });
    if (p.startsWith('/projects/') && !p.includes('/access_tokens')) {
      const pr = projects[decodeURIComponent(p.slice('/projects/'.length))];
      return pr ? json(200, pr) : json(404, { message: '404 Project Not Found' });
    }
    if (m === 'POST' && p.endsWith('/access_tokens/self/rotate')) {
      if (opts.rotate === '403') return json(403, { message: '403 Forbidden' });
      if (opts.rotate === 'throw') throw new TypeError('fetch failed');
      const nt = n++ ? `glpat-cccccccccccccccccc${n}` : NEW, exp = JSON.parse(String(init.body)).expires_at;
      tokens[nt] = { ...t, expires_at: exp };
      t.active = false; // GitLab revokes the old one at once
      if (opts.rotate === 'throwAfter') throw new TypeError('socket hang up');
      return json(200, { token: nt, expires_at: exp });
    }
    return json(404, {});
  }) as typeof fetch;
  return { f, tokens, projects, calls, opts };
}

function world(opts: { anyBase?: boolean } = {}) { // anyBase: a standalone server (private addresses allowed)
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'joachim', 'sam'], trusted: ['blair'], admins: ['joachim'], defaultAgent: 'gaston', agents: ['gaston'], names: {}, version: 1 };
  ms.admins.add('blair');
  const gl = fakeGitlab();
  const sent: any[] = [], sched: Record<string, any> = {};
  let now = NOW, id = 0;
  const deps = { store: ms.store, sender: { send: async (_c: string, f: any) => { sent.push(f); return true } }, now: () => now, newId: () => `id${id++}`,
    schedules: { put: async (name: string, cron: string, enabled: boolean, input: string) => { sched[name] = { cron, enabled, input } }, remove: async (name: string) => { delete sched[name] } },
    gitlab: { privateOk: !!opts.anyBase, fetch: gl.f } } as unknown as Deps;
  const replies: any[] = [];
  const send = async (who: string, f: any) => {
    try { await gitlab.human(deps, { kind: 'human', id: who }, { client_id: 'c1', space: 'civic', ...f }, async r => { replies.push(r); return true }, 'conn'); }
    catch (e: any) { replies.push({ type: 'error', code: e.code }) }
    return replies.at(-1);
  };
  return { ms, deps, gl, sent, sched, send, setNow: (x: number) => { now = x } };
}

test('protocol: base URL https only, project paths from lines or URLs of that instance, kinds, rotation due 7 days before', () => {
  assert.equal(gitlabBase('https://gitlab.com/'), 'https://gitlab.com');
  assert.equal(gitlabBase(' https://git.corp.local:8443/gitlab/ '), 'https://git.corp.local:8443/gitlab');
  for (const bad of ['http://gitlab.com', 'https://u:p@gitlab.com', 'https://gitlab.com?x=1', 'gitlab.com', 'ftp://x']) assert.equal(gitlabBase(bad), null, bad);
  const b = 'https://gitlab.com';
  assert.equal(gitlabPath('acme/sub/app', b), 'acme/sub/app');
  assert.equal(gitlabPath('https://gitlab.com/acme/sub/app.git', b), 'acme/sub/app');
  assert.equal(gitlabPath('https://gitlab.com/acme/app/-/issues/3', b), 'acme/app');
  assert.equal(gitlabPath('https://github.com/acme/app', b), null);
  assert.equal(gitlabPath('app', b), null);
  assert.equal(gitlabPath('https://git.corp/gl/acme/app', 'https://git.corp/gl'), 'acme/app');
  assert.equal(gitlabPath('https://git.corp/acme/app', 'https://git.corp/gl'), null);
  assert.deepEqual(gitlabPaths('acme/app\nACME/App\n\nnope', b), { paths: ['acme/app'], bad: ['nope'] });
  assert.equal(gitlabKind('project_42_bot_x', true), 'project');
  assert.equal(gitlabKind('group_7_bot_x', true), 'group');
  assert.equal(gitlabKind('svc', true), 'bot');
  assert.equal(gitlabKind('hugo', false), 'personal');
  assert.equal(rotatePath({ kind: 'project', user: 'project_42_bot_x' }), '/projects/42/access_tokens/self/rotate');
  assert.equal(rotatePath({ kind: 'group', user: 'group_7_bot_x' }), '/groups/7/access_tokens/self/rotate');
  assert.equal(rotatePath({ kind: 'bot', user: 'svc' }), '/personal_access_tokens/self/rotate');
  assert.equal(rotateDue('2026-11-28', NOW), true);
  assert.equal(rotateDue('2026-11-29', NOW), false); // end of that day: 7 d 14 h away
  assert.equal(rotateDue('2026-12-01', NOW), false);
  assert.equal(rotateDue(null, NOW), false);
});

test('gitlab.save: checks token and projects, stores the token apart, never sends it back; schedule set; admins only', async () => {
  const w = world();
  assert.equal((await w.send('sam', { type: 'gitlab.get' })).code, 'forbidden'); // a member, not an admin
  const r = await w.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: ['acme/sub/app'] }); // admin of the space
  assert.equal(r.type, 'gitlab.state');
  assert.equal(r.status.kind, 'project');
  assert.deepEqual(r.status.scopes, ['api']);
  assert.equal(r.status.expiresAt, '2026-12-20');
  assert.equal(r.status.rotatedAt, null);
  assert.deepEqual(r.status.repos, [{ path: 'acme/sub/app', id: 42, url: 'https://gitlab.com/acme/sub/app', level: 40 }]);
  assert.ok(!JSON.stringify(r).includes(TOKEN));
  assert.ok(!JSON.stringify(w.ms.spaces.civic).includes(TOKEN)); // not in the space record (sent to every member)
  assert.equal((await gitlabConn(w.deps, 'civic'))!.token, TOKEN);
  assert.equal(w.sched['civic.gitlab'].cron, ROTATE_CRON);
  assert.ok(!JSON.stringify(await w.send('joachim', { type: 'gitlab.get' })).includes(TOKEN));
  // Projects changed, token kept (not resent)
  w.gl.projects['acme/other'] = { id: 43, path_with_namespace: 'acme/other', web_url: 'https://gitlab.com/acme/other' };
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: ['acme/sub/app', 'acme/other'] })).status.repos.length, 2);
  // Refusals: unknown project (with which), bad token, no scope, an address inside the network on the team hub
  const e = await w.send('joachim', { type: 'gitlab.save', repos: ['acme/missing'] });
  assert.deepEqual([e.code, e.detail], ['gitlab_repo', 'acme/missing']);
  assert.equal((await w.send('joachim', { type: 'gitlab.save', token: 'glpat-zzzzzzzzzzzzzzzzzzzz', repos: [] })).code, 'gitlab_token');
  w.gl.tokens['glpat-scopeless-000000'] = { user: 'x', scopes: ['read_repository'], expires_at: null, active: true, bot: false };
  assert.equal((await w.send('joachim', { type: 'gitlab.save', token: 'glpat-scopeless-000000', repos: [] })).code, 'gitlab_scope');
  for (const base of ['https://127.0.0.1', 'https://10.0.0.5:8443', 'https://169.254.169.254', 'https://[::1]', 'https://[fd00::1]', 'https://localhost', 'https://git.localhost', 'https://[::ffff:192.168.1.1]'])
    assert.equal((await w.send('blair', { type: 'gitlab.save', token: TOKEN, base, repos: [] })).code, 'gitlab_base', base);
  w.gl.opts.down = true;
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: [] })).code, 'gitlab_unreachable');
  w.gl.opts.down = false;
  // An internal CA the server was not given: fetch's TypeError carries the TLS code in its cause -> gitlab_tls
  w.gl.opts.tls = true;
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: [] })).code, 'gitlab_tls');
  w.gl.opts.tls = false;
  assert.equal((await gitlabConn(w.deps, 'civic'))!.status.repos.length, 2); // refusals changed nothing
  // Disconnect: token gone, schedule removed
  assert.equal((await w.send('joachim', { type: 'gitlab.delete' })).status, null);
  assert.equal(await gitlabConn(w.deps, 'civic'), null);
  assert.equal(w.sched['civic.gitlab'], undefined);
});

test('team hub: another public https instance, named by a global admin; SSL check off by a global admin only, kept on later saves', async () => {
  const w = world();
  assert.equal((await w.send('joachim', { type: 'gitlab.save', token: TOKEN, base: 'https://git.corp', repos: [] })).code, 'forbidden');
  const r = await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'https://git.corp/', repos: [] });
  assert.equal(r.status.base, 'https://git.corp');
  assert.equal(r.status.insecure, undefined);
  const urls: string[] = [];
  const f1 = w.deps.gitlab!.fetch!;
  w.deps.gitlab!.fetch = (async (u: any, init: any) => { urls.push(String(u)); return f1(u, init) }) as typeof fetch;
  await w.send('joachim', { type: 'gitlab.save', repos: [] }); // a space admin keeps the instance a global admin named
  assert.ok(urls.length && urls.every(u => u.startsWith('https://git.corp/api/v4/')), urls.join());
  w.deps.gitlab!.fetch = f1;
  // A space admin may not turn the check off…
  assert.equal((await w.send('joachim', { type: 'gitlab.save', insecure: true, repos: [] })).code, 'forbidden');
  // …a global admin may; the flag reaches every call (init.insecure, read by nodeFetch) and the status
  const seen: boolean[] = [];
  const f0 = w.deps.gitlab!.fetch!;
  w.deps.gitlab!.fetch = (async (u: any, init: any) => { seen.push(!!init?.insecure); return f0(u, init) }) as typeof fetch;
  const r2 = await w.send('blair', { type: 'gitlab.save', insecure: true, repos: [] });
  assert.equal(r2.status.insecure, true);
  assert.ok(seen.length && seen.every(Boolean));
  assert.equal((await gitlabConn(w.deps, 'civic'))!.insecure, true);
  // A space admin's save (no flag sent) keeps it; another instance starts checked again
  seen.length = 0;
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: [] })).status.insecure, true);
  assert.ok(seen.every(Boolean));
  const r3 = await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'https://gitlab.com', repos: [] });
  assert.equal(r3.status.insecure, undefined);
  assert.equal((await gitlabConn(w.deps, 'civic'))!.insecure, undefined);
  // A space admin may turn it back on (checking again is never refused)
  await w.send('blair', { type: 'gitlab.save', base: 'https://gitlab.com', insecure: true, repos: [] });
  assert.equal((await w.send('joachim', { type: 'gitlab.save', insecure: false, repos: [] })).status.insecure, undefined);
});

test('standalone: another https instance, named by a global admin only', async () => {
  const w = world({ anyBase: true });
  assert.equal((await w.send('joachim', { type: 'gitlab.save', token: TOKEN, base: 'https://git.corp', repos: [] })).code, 'forbidden');
  assert.equal((await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'http://git.corp', repos: [] })).code, 'gitlab_base');
  const r = await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'https://git.corp/', repos: [] });
  assert.equal(r.status.base, 'https://git.corp');
  assert.equal(r.anyBase, true);
  assert.ok(w.gl.calls.every(c => !c.includes('gitlab.com')));
  // An internal instance is allowed on a standalone server
  assert.equal((await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'https://10.0.0.5', repos: [] })).status.base, 'https://10.0.0.5');
  await w.send('blair', { type: 'gitlab.save', token: TOKEN, base: 'https://git.corp', repos: [] });
  // The space admin keeps that instance (no base sent)
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: [] })).status.base, 'https://git.corp');
});

test('rotation: not before J-7; then rotated for 30 days, new token stored, old one never used again; daily fire owns it', async () => {
  const w = world();
  await w.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: ['acme/sub/app'] });
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'none'); // expires Dec 20: 28 days left
  w.setNow(Date.parse('2026-12-14T04:17:00Z'));
  const calls = w.gl.calls.length;
  assert.deepEqual(await fireSchedule(w.deps, JSON.parse(w.sched['civic.gitlab'].input)), { result: 'rotated' });
  assert.deepEqual(w.gl.calls.slice(calls), ['POST /api/v4/projects/42/access_tokens/self/rotate aaaa']);
  const c = (await gitlabConn(w.deps, 'civic'))!;
  assert.equal(c.token, NEW);
  assert.equal(c.status.expiresAt, '2027-01-13');
  assert.equal(c.status.rotatedAt, Date.parse('2026-12-14T04:17:00Z'));
  assert.equal(c.rotating, undefined);
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'none'); // fresh again
  // The Settings still work on the new token (project change, token not resent), rotation date kept
  const r = await w.send('joachim', { type: 'gitlab.get' });
  assert.equal(r.status.rotatedAt, c.status.rotatedAt);
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: ['acme/sub/app'] })).status.rotatedAt, c.status.rotatedAt);
  assert.ok(w.gl.calls.slice(calls + 1).every(x => x.endsWith('bbbb')));
});

test('rotation: one run at a time (conditional lock); a refusal alerts once in the General room, a pasted token clears it', async () => {
  const w = world();
  await w.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: [] });
  w.ms.threads['general-civic'] = { id: 'general-civic', space: 'civic', general: true, title: 'General', owner: 'gaston', state: 'calm', updatedAt: 0, version: 1 };
  w.setNow(Date.parse('2026-12-15T04:17:00Z'));
  // Lock held by a live run: nothing done
  const c0 = (await gitlabConn(w.deps, 'civic'))!;
  await w.ms.store.putItem('civic', 'GITLAB', { ...c0, version: c0.version + 1, rotating: Date.parse('2026-12-15T04:16:00Z') } as StoredGitlab, c0.version);
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'busy');
  assert.equal((await w.send('joachim', { type: 'gitlab.save', repos: [] })).code, 'gitlab_rotating');
  // Two runs at once: exactly one rotates
  const c1 = (await gitlabConn(w.deps, 'civic'))!;
  delete c1.rotating;
  await w.ms.store.putItem('civic', 'GITLAB', { ...c1, version: c1.version + 1 }, c1.version);
  const both = await Promise.all([rotateGitlab(w.deps, 'civic'), rotateGitlab(w.deps, 'civic')]);
  assert.deepEqual(both.sort(), ['busy', 'rotated']);
  assert.equal(w.gl.calls.filter(x => x.startsWith('POST')).length, 1);
  // Refused (no self_rotate right): token kept, alert set and posted once
  w.setNow(Date.parse('2027-01-08T04:17:00Z'));
  w.gl.opts.rotate = '403';
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'gitlab_scope');
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'gitlab_scope');
  const c = (await gitlabConn(w.deps, 'civic'))!;
  assert.equal(c.token, NEW);
  assert.equal(c.rotating, undefined);
  assert.equal(c.status.alert!.code, 'gitlab_scope');
  const lines = w.ms.msgs.filter((m: any) => m.thread === 'general-civic');
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, /GitLab token to replace/);
  assert.ok(!lines[0].text.includes('glpat'));
  // Replaced by hand: alert gone
  w.gl.tokens['glpat-handmade-0000000'] = { user: 'svc', scopes: ['api'], expires_at: '2027-06-01', active: true, bot: true };
  const r = await w.send('joachim', { type: 'gitlab.save', token: 'glpat-handmade-0000000', repos: [] });
  assert.equal(r.status.alert, undefined);
  assert.equal(r.status.kind, 'bot');
});

test('rotation: no answer keeps the lock; the next run checks the token first and never rotates a revoked one', async () => {
  const w = world();
  await w.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: [] });
  w.ms.threads['general-civic'] = { id: 'general-civic', space: 'civic', general: true, title: 'General', owner: 'gaston', state: 'calm', updatedAt: 0, version: 1 };
  w.setNow(Date.parse('2026-12-15T04:17:00Z'));
  // GitLab rotated, the answer was lost: the stored token is now revoked
  w.gl.opts.rotate = 'throwAfter';
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'unanswered');
  assert.ok((await gitlabConn(w.deps, 'civic'))!.rotating);
  w.gl.opts.rotate = 'ok';
  w.setNow(Date.parse('2026-12-16T04:17:00Z'));
  const posts = w.gl.calls.filter(x => x.startsWith('POST')).length;
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'gitlab_token');
  assert.equal(w.gl.calls.filter(x => x.startsWith('POST')).length, posts); // no second rotate with the revoked token
  assert.equal((await gitlabConn(w.deps, 'civic'))!.status.alert!.code, 'gitlab_token');
  // Network down before GitLab saw it: the token still works, the next run rotates
  const w2 = world();
  await w2.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: [] });
  w2.setNow(Date.parse('2026-12-15T04:17:00Z'));
  w2.gl.opts.rotate = 'throw';
  assert.equal(await rotateGitlab(w2.deps, 'civic'), 'unanswered');
  w2.gl.opts.rotate = 'ok';
  w2.setNow(Date.parse('2026-12-15T04:30:00Z'));
  assert.equal(await rotateGitlab(w2.deps, 'civic'), 'rotated');
  assert.equal((await gitlabConn(w2.deps, 'civic'))!.token, NEW);
});

test('rotation: a token pasted while a rotation runs wins; the rotated one is dropped, not written over it', async () => {
  const w = world();
  await w.send('joachim', { type: 'gitlab.save', token: TOKEN, repos: [] });
  w.setNow(Date.parse('2026-12-15T04:17:00Z'));
  w.gl.tokens['glpat-handmade-0000000'] = { user: 'svc', scopes: ['api'], expires_at: '2027-06-01', active: true, bot: true };
  // Paste lands between the lock and the write of the rotated token
  const orig = w.gl.f;
  (w.deps as any).gitlab.fetch = (async (u: string, init: RequestInit) => {
    const r = await orig(u, init);
    if (init.method === 'POST') { (w.deps as any).gitlab.fetch = orig; await w.send('joachim', { type: 'gitlab.save', token: 'glpat-handmade-0000000', repos: [] }); }
    return r;
  }) as typeof fetch;
  assert.equal(await rotateGitlab(w.deps, 'civic'), 'busy');
  const c: StoredGitlab = (await gitlabConn(w.deps, 'civic'))!;
  assert.equal(c.token, 'glpat-handmade-0000000');
  assert.equal(c.rotating, undefined);
});
