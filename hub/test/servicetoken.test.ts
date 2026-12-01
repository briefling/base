// BRIEFLING_SERVICE_TOKEN (hub/src/server.ts humanOf): with OIDC, an app holding no person's session (the hosting app)
// signs in as the `admin` user with this shared secret, over the WebSocket and the admin HTTP API alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { HOME, startServer } from '../src/server.ts';

const SECRET = 'svc_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
// An issuer nobody listens on: the service token must be decided before any ID-token check reaches it.
const oidc = { issuer: 'http://127.0.0.1:9/dex', clientId: 'briefling', admins: ['boss@example.org'] };
const quiet = { port: 0, tick: false, log: () => {}, machine: { path: '' } };

/** Opens the hub's WebSocket with `token`: the frames it got after `send`, or the refusal's HTTP status. */
function session(port: number, token: string) {
  return new Promise<{ status?: number; ws?: WebSocket; next: (pred: (f: any) => boolean) => Promise<any> }>((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['briefling.v2', token]);
    const got: any[] = [], waiting: { pred: (f: any) => boolean; done: (f: any) => void }[] = [];
    ws.on('message', d => { const f = JSON.parse(String(d)); got.push(f); for (const w of [...waiting]) if (w.pred(f)) { waiting.splice(waiting.indexOf(w), 1); w.done(f) } });
    const next = (pred: (f: any) => boolean) => new Promise<any>((done, fail) => {
      const hit = got.find(pred); if (hit) return done(hit);
      waiting.push({ pred, done }); setTimeout(() => fail(new Error('no frame')), 3000);
    });
    ws.on('open', () => res({ ws, next }));
    ws.on('unexpected-response', (_q, r) => res({ status: r.statusCode, next }));
    ws.on('error', () => {});
  });
}
const localAgents = (port: number, bearer: string) => fetch(`http://127.0.0.1:${port}/local/agents`, { headers: { Authorization: `Bearer ${bearer}` } }).then(r => r.status);

test('service token with OIDC: the admin user over WS (space.invite, agent.invite) and /local; anything else refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bl-svc-'));
  const s = await startServer({ ...quiet, dataDir: join(dir, 'data'), oidc, serviceToken: SECRET });
  try {
    assert.equal(s.adminToken, '', 'no admin token is offered with OIDC');
    const fileToken = readFileSync(join(dir, 'data', 'admin-token'), 'utf8').trim();
    assert.equal((await session(s.port, fileToken)).status, 401, 'the admin-token file stays refused with OIDC');
    assert.equal((await session(s.port, SECRET.slice(0, -1) + 'X')).status, 401, 'one character off');
    assert.equal((await session(s.port, SECRET + 'X')).status, 401, 'longer');
    assert.equal(await localAgents(s.port, SECRET.slice(1)), 401);
    assert.equal(await localAgents(s.port, SECRET), 200, 'the admin HTTP API takes it');

    const c = await session(s.port, SECRET);
    assert.ok(c.ws, `connected (got ${c.status})`);
    c.ws!.send(JSON.stringify({ v: 2, type: 'space.invite', client_id: 'i1', space: HOME, email: 'Ana@Example.org' }));
    const inv = await c.next(f => f.client_id === 'i1' || f.ref === 'i1');
    assert.equal(inv.type, 'space.invited', JSON.stringify(inv));
    assert.deepEqual(inv.invites.map((i: any) => i.email), ['ana@example.org'], 'a pending invitation of Home (joined at the first sign-in)');
    c.ws!.send(JSON.stringify({ v: 2, type: 'agent.invite', client_id: 'a1', space: HOME, agent: 'clara' }));
    const ag = await c.next(f => f.client_id === 'a1' || f.ref === 'a1');
    assert.equal(ag.type, 'agent.invited', JSON.stringify(ag));
    assert.equal(ag.result, 'link');
    assert.ok(ag.code, 'a one-time join code for the new agent');
    c.ws!.close();
  } finally { await s.close(); rmSync(dir, { recursive: true, force: true }) }
});

test('service token: a short or odd secret refuses the start; without OIDC it is ignored and the admin token stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bl-svc-'));
  try {
    await assert.rejects(startServer({ ...quiet, dataDir: join(dir, 'a'), oidc, serviceToken: 'x'.repeat(31) }), /BRIEFLING_SERVICE_TOKEN/);
    await assert.rejects(startServer({ ...quiet, dataDir: join(dir, 'a'), oidc, serviceToken: 'é'.repeat(40) }), /BRIEFLING_SERVICE_TOKEN/);
    const logs: string[] = [];
    const s = await startServer({ ...quiet, dataDir: join(dir, 'b'), serviceToken: SECRET, log: (l: string) => void logs.push(l) });
    try {
      assert.ok(logs.some(l => /SERVICE_TOKEN ignored/.test(l)));
      assert.equal((await session(s.port, SECRET)).status, 401, 'not a token without OIDC');
      const c = await session(s.port, s.adminToken);
      assert.ok(c.ws, 'the admin token works as before'); c.ws!.close();
    } finally { await s.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
});
