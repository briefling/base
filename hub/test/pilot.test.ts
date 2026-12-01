import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePilot, validatePilot, rateKey, PILOT_PK, RATE_PER_HOUR, MAX_BODY, type PilotDb, type PilotItem } from '../src/pilot.ts';
import { viewerIp } from '../src/handlers/pilot.ts';

// Same semantics as the DynamoDB conditional ADD of handlers/pilot.ts.
const fakeDb = () => {
  const counters = new Map<string, number>(); const items: PilotItem[] = [];
  const db: PilotDb = {
    async bump(k, max) { const id = `${k.pk}|${k.sk}`; const n = counters.get(id) ?? 0; if (n >= max) return false; counters.set(id, n + 1); return true },
    async put(item) { items.push(item) },
  };
  return { db, items, counters };
};
const form = (over: Record<string, unknown> = {}) => JSON.stringify({ name: 'Ada Lovelace', email: 'Ada@Example.com', company: 'Analytical',
  role: 'CTO', teamSize: '6-20', agents: ['Claude Code', 'Codex'], linkedin: 'https://www.linkedin.com/in/ada', consent: true, website: '', ...over });
const post = (body: string, ip = '203.0.113.7', now = 1_764_000_000_000) => ({ method: 'POST', body, ip, now });

test('pilot: a valid sign-up is one PILOTS item « to_qualify », fields bounded and cleaned, no IP stored', async () => {
  const { db, items } = fakeDb();
  const r = await handlePilot(post(form({ name: '  Ada \n Lovelace ' })), db);
  assert.deepEqual(r, { status: 200, body: { ok: true } });
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.pk, PILOT_PK); assert.equal(it.sk, `PILOT#${it.id}`); assert.equal(it.status, 'to_qualify');
  assert.equal(it.name, 'Ada Lovelace'); assert.equal(it.email, 'ada@example.com'); assert.deepEqual(it.agents, ['Claude Code', 'Codex']);
  assert.equal(it.ttl, undefined, 'kept until qualified');
  assert.ok(!JSON.stringify(it).includes('203.0.113.7'));
  assert.ok(!('consent' in it) && !('website' in it));
});

test('pilot: validation refuses each bad field by name', () => {
  const bad: [Record<string, unknown>, string][] = [
    [{ name: '' }, 'name'], [{ name: 'x'.repeat(101) }, 'name'], [{ email: 'not-an-email' }, 'email'], [{ company: 3 }, 'company'],
    [{ role: undefined }, 'role'], [{ teamSize: '7' }, 'teamSize'], [{ agents: [] }, 'agents'], [{ agents: 'Codex' }, 'agents'],
    [{ agents: Array.from({ length: 11 }, (_, i) => `a${i}`) }, 'agents'], [{ linkedin: 'https://evil.example/in/ada' }, 'linkedin'],
    [{ linkedin: 'javascript:alert(1)' }, 'linkedin'], [{ consent: 'yes' }, 'consent'], [{ consent: false }, 'consent'],
  ];
  for (const [over, field] of bad) assert.deepEqual(validatePilot(JSON.parse(form(over))), { error: field }, JSON.stringify(over));
  assert.deepEqual(validatePilot([]), { error: 'bad_body' });
  assert.ok('input' in validatePilot(JSON.parse(form({ linkedin: '' }))), 'LinkedIn is optional');
});

test('pilot: transport refusals store nothing (method, size, JSON, missing IP)', async () => {
  const { db, items, counters } = fakeDb();
  assert.equal((await handlePilot({ ...post(form()), method: 'GET' }, db)).status, 405);
  assert.equal((await handlePilot(post(form({ role: 'x'.repeat(MAX_BODY) })), db)).status, 413);
  assert.equal((await handlePilot(post('{nope'), db)).status, 400);
  assert.deepEqual(await handlePilot(post(form(), ''), db), { status: 400, body: { error: 'no_ip' } });
  assert.equal(items.length, 0); assert.equal(counters.size, 0);
});

test('pilot: honeypot filled = same 200 as a person, nothing stored, no counter', async () => {
  const { db, items, counters } = fakeDb();
  assert.deepEqual(await handlePilot(post(form({ website: 'http://spam' })), db), { status: 200, body: { ok: true } });
  assert.equal(items.length, 0); assert.equal(counters.size, 0);
});

test('pilot: rate limit per hashed IP and hour, others unaffected, next hour open again', async () => {
  const { db, items, counters } = fakeDb();
  for (let i = 0; i < RATE_PER_HOUR; i++) assert.equal((await handlePilot(post(form()), db)).status, 200);
  assert.deepEqual(await handlePilot(post(form()), db), { status: 429, body: { error: 'rate_limited' } });
  assert.equal(items.length, RATE_PER_HOUR);
  assert.equal((await handlePilot(post(form(), '198.51.100.1'), db)).status, 200, 'another IP');
  assert.equal((await handlePilot(post(form(), '203.0.113.7', 1_764_000_000_000 + 3_600_000), db)).status, 200, 'next hour');
  for (const k of counters.keys()) assert.ok(!k.includes('203.0.113') && /^PILOTRATE#[0-9a-f]{32}\|H#\d+$/.test(k), k);
  assert.notEqual(rateKey('203.0.113.7', 0).pk, rateKey('203.0.113.7', 3_600_000).pk, 'hash changes with the hour');
});

test('pilot: viewer IP read from CloudFront-Viewer-Address, port dropped (IPv4 and IPv6)', () => {
  assert.equal(viewerIp('203.0.113.7:46532'), '203.0.113.7');
  assert.equal(viewerIp('2001:db8::1:46532'), '2001:db8::1');
  assert.equal(viewerIp(undefined), '');
});
