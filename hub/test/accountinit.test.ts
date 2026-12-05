import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAccountInit, rateKey, sameToken, RATE_PER_HOUR, MAX_BODY, MAX_TOKEN, type AccountInitDeps } from '../src/accountinit.ts';

const TOKEN = 'a'.repeat(43);
const NOW = 1_764_000_000_000;

// Fake directory + profiles, same semantics as Cognito (user name = e-mail) and the conditional ADD of the handler.
const fake = (token: string | null = TOKEN) => {
  const accounts = new Map<string, string>(); const validated = new Set<string>(); const invited: string[] = [];
  const counters = new Map<string, number>();
  const deps: AccountInitDeps = {
    async token() { return token },
    async bump(k, max) { const id = `${k.pk}|${k.sk}`; const n = counters.get(id) ?? 0; if (n >= max) return false; counters.set(id, n + 1); return true },
    users: {
      async findByEmail(email) { const id = accounts.get(email); return id ? [id] : [] },
      async invite(email) { const id = `sub-${accounts.size + 1}`; accounts.set(email, id); invited.push(email); return { id, created: true } },
    },
    async validate(account) { validated.add(account) },
  };
  return { deps, accounts, validated, invited, counters };
};
const call = (deps: AccountInitDeps, over: { method?: string; body?: string; token?: string | undefined; now?: number } = {}) =>
  handleAccountInit({ method: 'POST', body: JSON.stringify({ email: 'Ada@Example.com' }), token: TOKEN, now: NOW, ...over }, deps);

test('account init: a new address is invited once and validated, the address lower-cased', async () => {
  const f = fake();
  assert.deepEqual(await call(f.deps), { status: 200, body: { ok: true } });
  assert.deepEqual(f.invited, ['ada@example.com']);
  assert.deepEqual([...f.validated], ['sub-1']);
});

test('account init: idempotent, an existing account gets the same 200, no second invitation, validated', async () => {
  const f = fake();
  f.accounts.set('ada@example.com', 'sub-old');
  const r1 = await call(f.deps), r2 = await call(f.deps);
  assert.deepEqual(r1, { status: 200, body: { ok: true } });
  assert.deepEqual(r2, r1, 'same answer: it never says whether the account existed');
  assert.deepEqual(f.invited, []);
  assert.deepEqual([...f.validated], ['sub-old']);
  const g = fake();
  assert.deepEqual(await call(g.deps), r1, 'a created account answers the same');
});

test('account init: token missing, wrong, too long or not configured = refused before anything', async () => {
  for (const token of [undefined, '', 'b'.repeat(43), TOKEN + 'x', 'a'.repeat(MAX_TOKEN + 1)]) {
    const f = fake();
    assert.deepEqual(await call(f.deps, { token }), { status: 401, body: { error: 'unauthorized' } }, String(token));
    assert.equal(f.counters.size, 0); assert.equal(f.invited.length, 0); assert.equal(f.validated.size, 0);
  }
  const off = fake(null);
  assert.deepEqual(await call(off.deps), { status: 503, body: { error: 'off' } });
  assert.deepEqual(await call(off.deps, { token: '' }), { status: 503, body: { error: 'off' } }, 'off even with an empty token');
  assert.equal(off.invited.length, 0);
});

test('account init: transport and body refusals invite nothing', async () => {
  const cases: [Parameters<typeof call>[1], number, string][] = [
    [{ method: 'GET' }, 405, 'method'],
    [{ body: JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(MAX_BODY) }) }, 413, 'too_large'],
    [{ body: '{nope' }, 400, 'bad_body'],
    [{ body: '[]' }, 400, 'email'], [{ body: 'null' }, 400, 'email'], [{ body: '{}' }, 400, 'email'],
    [{ body: JSON.stringify({ email: 'not-an-email' }) }, 400, 'email'],
    [{ body: JSON.stringify({ email: 'a"b@x.co' }) }, 400, 'email'], // never inside the Cognito filter string
    [{ body: JSON.stringify({ email: 42 }) }, 400, 'email'],
  ];
  for (const [over, status, error] of cases) {
    const f = fake();
    assert.deepEqual(await call(f.deps, over), { status, body: { error } }, JSON.stringify(over));
    assert.equal(f.invited.length, 0); assert.equal(f.validated.size, 0); assert.equal(f.counters.size, 0);
  }
});

test('account init: rate limit per hour on the stack, next hour open again', async () => {
  const f = fake();
  for (let i = 0; i < RATE_PER_HOUR; i++) assert.equal((await call(f.deps, { body: JSON.stringify({ email: `u${i}@example.com` }) })).status, 200);
  assert.deepEqual(await call(f.deps, { body: JSON.stringify({ email: 'late@example.com' }) }), { status: 429, body: { error: 'rate_limited' } });
  assert.ok(!f.invited.includes('late@example.com'));
  assert.equal((await call(f.deps, { body: JSON.stringify({ email: 'late@example.com' }), now: NOW + 3_600_000 })).status, 200);
  assert.notDeepEqual(rateKey(NOW), rateKey(NOW + 3_600_000));
});

test('account init: token comparison', () => {
  assert.ok(sameToken(TOKEN, TOKEN));
  assert.ok(!sameToken(TOKEN, TOKEN.slice(1)));
  assert.ok(!sameToken('', TOKEN));
});
