// The update check's fetch through the environment's proxy (hub/src/proxyfetch.ts): a fake proxy is the only one that
// knows the registry's name (`.invalid` never resolves), loopback stays direct, no proxy = the global fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createServer as createTls } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { lookup } from 'node:dns/promises';
import { join } from 'node:path';
import { nodeFetch, privateAddress, privateHost, proxyEnv, proxyFetch, PRIVATE_CODE } from '../src/proxyfetch.ts';
import { tlsError } from '../src/gitlab.ts';

const listen = (s: Server) => new Promise<number>(r => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)));
const manifest = (host: string) => ({ name: 'briefling', version: '9.9.9',
  dist: { tarball: `http://${host}/briefling/-/briefling-9.9.9.tgz`, integrity: `sha512-${'A'.repeat(86)}==` } });

test('proxyEnv: none without a proxy; either case; NO_PROXY kept and completed with loopback', () => {
  assert.equal(proxyEnv({ PATH: '/bin' }), null);
  assert.equal(proxyFetch({}), fetch);
  assert.deepEqual(proxyEnv({ https_proxy: 'http://p:3128' }), { HTTPS_PROXY: 'http://p:3128', NO_PROXY: 'localhost,127.0.0.1,::1' });
  assert.deepEqual(proxyEnv({ HTTP_PROXY: 'http://p:3128', NO_PROXY: '.corp, 127.0.0.1' }),
    { HTTP_PROXY: 'http://p:3128', NO_PROXY: '.corp,127.0.0.1,localhost,::1' });
});

test('proxyFetch: the registry through the proxy (http absolute URI, https CONNECT), loopback direct', async () => {
  const seen: string[] = [];
  const proxy = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url === 'http://registry.invalid/briefling/latest') return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(manifest('registry.invalid')));
    res.writeHead(404).end();
  });
  proxy.on('connect', (req, sock) => { seen.push(`CONNECT ${req.url}`); sock.end('HTTP/1.1 403 Forbidden\r\n\r\n') });
  const local = createServer(async (q, res) => {
    if (q.method === 'GET') return void res.writeHead(200).end('direct');
    let b = ''; for await (const c of q) b += c;
    res.writeHead(200).end(`${q.method} ${b}`);
  });
  const [pp, lp] = await Promise.all([listen(proxy), listen(local)]);
  const P = `http://127.0.0.1:${pp}`;
  try {
    const f = proxyFetch({ HTTP_PROXY: P, HTTPS_PROXY: P });
    // without the proxy the name does not resolve: the manifest only comes through it
    await assert.rejects(fetch('http://registry.invalid/briefling/latest'));
    assert.deepEqual(await (await f('http://registry.invalid/briefling/latest', { headers: { Accept: 'application/json' } })).json(), manifest('registry.invalid'));
    await assert.rejects(f('https://registry.invalid/briefling/latest', { signal: AbortSignal.timeout(5000) }));
    assert.equal((await f('http://registry.invalid/nope')).status, 404);
    assert.equal(await (await f(`http://127.0.0.1:${lp}/x`)).text(), 'direct');
    // GitLab writes of a standalone server: method and body go through (PUT labels, POST issue, merge)
    assert.equal(await (await f(`http://127.0.0.1:${lp}/w`, { method: 'PUT', body: '{"add_labels":"é"}', headers: { 'Content-Type': 'application/json' } })).text(), 'PUT {"add_labels":"é"}');
    assert.deepEqual(seen, ['GET http://registry.invalid/briefling/latest', 'CONNECT registry.invalid:443', 'GET http://registry.invalid/nope']);
  } finally { proxy.close(); local.close() }
});

test('privateAddress / privateHost: loopback, private networks, metadata, unique-local, mapped forms refused; public kept', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1']) assert.ok(privateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.ok(!privateAddress(ip), ip);
  for (const h of ['localhost', 'LOCALHOST.', 'git.localhost', '[::1]', '127.0.0.1']) assert.ok(privateHost(h), h);
  for (const h of ['gitlab.com', 'git.corp.example', '[2606:4700::1111]']) assert.ok(!privateHost(h), h);
});

// A self-signed instance on loopback: refused by default (gitlab_tls), read with `insecure` on that call only, and the
// team hub's guard refuses the loopback address before connecting.
test('nodeFetch: certificate checked by default, unchecked per call (init.insecure) only; guard refuses loopback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'nf-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'),
    '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' }); }
  catch { rmSync(dir, { recursive: true, force: true }); t.skip('no openssl'); return; }
  const srv = createTls({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (_q, res) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":1}'));
  const port = await new Promise<number>(r => srv.listen(0, '127.0.0.1', () => r((srv.address() as { port: number }).port)));
  const u = `https://127.0.0.1:${port}/api/v4/user`;
  try {
    const f = nodeFetch();
    await assert.rejects(f(u), (e: unknown) => tlsError(e), 'self-signed: refused, as a TLS error');
    assert.deepEqual(await (await f(u, { insecure: true } as RequestInit)).json(), { ok: 1 });
    await assert.rejects(f(u), (e: unknown) => tlsError(e), 'the next call without the flag is checked again');
    await assert.rejects(fetch(u), 'the global fetch still checks');
    await assert.rejects(nodeFetch({ guard: true })(u, { insecure: true } as RequestInit), (e: any) => e?.cause?.code === PRIVATE_CODE);
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('nodeFetch guard: a name (not an IP) that resolves to a private address is refused when the socket connects', async t => {
  // The machine's own name: /etc/hosts maps it to loopback or the machine's private address, it is no IP literal nor *.localhost.
  const name = hostname();
  const addrs = await lookup(name, { all: true }).catch(() => []);
  if (privateHost(name) || !addrs.length || !addrs.every(a => privateAddress(a.address))) { t.skip(`${name} does not resolve to private addresses only`); return; }
  await assert.rejects(nodeFetch({ guard: true })(`https://${name}:1/x`), (e: any) => e?.code === PRIVATE_CODE || e?.cause?.code === PRIVATE_CODE);
});
