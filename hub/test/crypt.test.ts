// hub/src/crypt.ts: AES-256-GCM seal/open bound to space + row, data keys per space, master key providers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Crypt, bytesMasterKey, fileMasterKey, kmsMasterKey, parseMasterKey, openWith, sealWith, type KeyStore, type KmsLike, type MasterKey } from '../src/crypt.ts';

/** Wrapped keys per space; `spaces` = the spaces that exist (putSpaceKey refuses the others, like the real stores). */
function keyStore(spaces: string[]) {
  const keys: Record<string, string> = {};
  let gets = 0;
  const s: KeyStore = {
    getSpaceKey: async sp => { gets++; await new Promise(r => setImmediate(r)); return keys[sp] ?? null },
    putSpaceKey: async (sp, k) => { await new Promise(r => setImmediate(r)); if (!spaces.includes(sp) || keys[sp]) return false; keys[sp] = k; return true },
  };
  return { s, keys, gets: () => gets };
}

/** Counting fake of the KMS calls, with KMS's encryption-context check. */
function fakeKms() {
  const root = randomBytes(32);
  const n = { gen: 0, dec: 0 };
  const wrap = (ctx: string, plain: Buffer) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', root, iv); c.setAAD(Buffer.from(ctx)); const b = Buffer.concat([c.update(plain), c.final()]); return Buffer.concat([iv, b, c.getAuthTag()]) };
  const kms: KmsLike = {
    async generateDataKey(i) { n.gen++; const plain = randomBytes(32); return { Plaintext: plain, CiphertextBlob: wrap(JSON.stringify(i.EncryptionContext), plain) } },
    async decrypt(i) {
      n.dec++; const b = Buffer.from(i.CiphertextBlob), d = createDecipheriv('aes-256-gcm', root, b.subarray(0, 12));
      d.setAAD(Buffer.from(JSON.stringify(i.EncryptionContext))); d.setAuthTag(b.subarray(b.length - 16));
      return { Plaintext: Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]) };
    },
  };
  return { kms, n };
}

test('seal/open: round trip, fresh iv each time, unicode and empty text', () => {
  const k = randomBytes(32);
  for (const t of ['', 'bonjour', 'é🙂'.repeat(1000), 'x'.repeat(1_000_000)]) assert.equal(openWith(k, 's', 'THREAD#t', 'MSG#1', sealWith(k, 's', 'THREAD#t', 'MSG#1', t)), t);
  assert.notEqual(sealWith(k, 's', 'p', 'k', 'same'), sealWith(k, 's', 'p', 'k', 'same'), 'random iv: same text, different ciphertext');
});

test('open refuses a wrong key, a moved value (other space, pk or sk) and a tampered one', () => {
  const k = randomBytes(32), c = sealWith(k, 'a', 'THREAD#t', 'MSG#1', 'secret');
  assert.throws(() => openWith(randomBytes(32), 'a', 'THREAD#t', 'MSG#1', c), 'wrong key');
  assert.throws(() => openWith(k, 'b', 'THREAD#t', 'MSG#1', c), 'other space');
  assert.throws(() => openWith(k, 'a', 'THREAD#u', 'MSG#1', c), 'other pk');
  assert.throws(() => openWith(k, 'a', 'THREAD#t', 'MSG#2', c), 'other sk');
  const b = Buffer.from(c, 'base64'); b[20] ^= 1;
  assert.throws(() => openWith(k, 'a', 'THREAD#t', 'MSG#1', b.toString('base64')), 'tampered ciphertext');
  assert.throws(() => openWith(k, 'a', 'THREAD#t', 'MSG#1', 'cGxhaW4='), 'too short / not sealed');
  // No AAD splicing: "a\0b" + "c" and "a" + "b\0c" are different rows.
  const d = sealWith(k, 'a', 'x\0y', 'z', 't');
  assert.throws(() => openWith(k, 'a', 'x', 'y\0z', d));
});

test('Crypt: key created at the first write, reused, read of a space without key refused', async () => {
  const ks = keyStore(['s1', 's2']), { kms, n } = fakeKms();
  const c = new Crypt(ks.s, kmsMasterKey(kms, 'arn:k'));
  await assert.rejects(c.open('s1', 'p', 'k', 'AQ=='), /no key/);
  const v = await c.seal('s1', 'p', 'k', 'hello');
  assert.ok(ks.keys.s1.startsWith('kms:'));
  assert.equal(await c.open('s1', 'p', 'k', v), 'hello');
  assert.equal(n.gen, 1); assert.equal(n.dec, 0, 'the creator keeps the plain key it generated');
  await c.seal('s2', 'p', 'k', 'x');
  assert.notEqual(ks.keys.s1, ks.keys.s2, 'one key per space');
  await assert.rejects(c.open('s2', 'p', 'k', v), 'a value of s1 does not open in s2');
  await assert.rejects(c.seal('nope', 'p', 'k', 'x'), /no space/, 'no space record, no key');
});

test('Crypt: another hub instance unwraps through KMS once, then serves from its cache until the TTL', async () => {
  const ks = keyStore(['s']), { kms, n } = fakeKms(), m = kmsMasterKey(kms, 'arn:k');
  const v = await new Crypt(ks.s, m).seal('s', 'p', 'k', 'hi');
  let now = 0;
  const b = new Crypt(ks.s, m, { ttlMs: 1000, now: () => now });
  for (let i = 0; i < 5; i++) assert.equal(await b.open('s', 'p', 'k', v), 'hi');
  assert.equal(n.dec, 1, 'one unwrap for five reads');
  now = 999; await b.open('s', 'p', 'k', v); assert.equal(n.dec, 1);
  now = 1001; await b.open('s', 'p', 'k', v); assert.equal(n.dec, 2, 'expired: unwrapped again');
});

test('Crypt: the cache is bounded, least recently used out first', async () => {
  const sp = ['a', 'b', 'c'], ks = keyStore(sp), { kms, n } = fakeKms(), m = kmsMasterKey(kms, 'arn:k');
  const vals: Record<string, string> = {};
  for (const s of sp) vals[s] = await new Crypt(ks.s, m).seal(s, 'p', 'k', s);
  const c = new Crypt(ks.s, m, { max: 2 });
  await c.open('a', 'p', 'k', vals.a); await c.open('b', 'p', 'k', vals.b);
  await c.open('a', 'p', 'k', vals.a); // a used last
  await c.open('c', 'p', 'k', vals.c); // evicts b
  const d = n.dec;
  await c.open('a', 'p', 'k', vals.a); assert.equal(n.dec, d, 'a still cached');
  await c.open('b', 'p', 'k', vals.b); assert.equal(n.dec, d + 1, 'b was evicted');
});

test('Crypt: concurrent first writes create ONE key, in one instance and across instances', async () => {
  const ks = keyStore(['s']), { kms, n } = fakeKms(), m = kmsMasterKey(kms, 'arn:k');
  const one = new Crypt(ks.s, m);
  const same = await Promise.all(Array.from({ length: 10 }, (_, i) => one.seal('s', 'p', `k${i}`, `v${i}`)));
  assert.equal(n.gen, 1, 'one instance: the loads are shared');
  const ks2 = keyStore(['t']);
  const hubs = Array.from({ length: 4 }, () => new Crypt(ks2.s, m));
  const vals = await Promise.all(hubs.map((h, i) => h.seal('t', 'p', 'k', `v${i}`)));
  assert.ok(ks2.keys.t, 'one key stored');
  const reader = new Crypt(ks2.s, m);
  for (let i = 0; i < 4; i++) assert.equal(await reader.open('t', 'p', 'k', vals[i]), `v${i}`, 'every racer sealed with the winning key');
  for (let i = 0; i < 10; i++) assert.equal(await one.open('s', 'p', `k${i}`, same[i]), `v${i}`);
});

test('kmsMasterKey: the encryption context is the space, a key moved to another space does not unwrap', async () => {
  const { kms } = fakeKms(), m = kmsMasterKey(kms, 'arn:k');
  const g = await m.generate('a');
  assert.deepEqual(await m.unwrap('a', g.wrapped), g.plain);
  await assert.rejects(m.unwrap('b', g.wrapped));
  await assert.rejects(m.unwrap('a', 'file:xx'), /not wrapped by KMS/);
});

test('fileMasterKey: one 32-byte owner-only file, reused by a restart, space-bound wraps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crypt-')), p = join(dir, 'master-key');
  const m1: MasterKey = fileMasterKey(p);
  const g = await m1.generate('a');
  assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.equal(Buffer.from(readFileSync(p, 'utf8').trim(), 'base64').length, 32);
  const m2 = fileMasterKey(p); // a restart reads the same file
  assert.deepEqual(await m2.unwrap('a', g.wrapped), g.plain);
  await assert.rejects(m2.unwrap('b', g.wrapped), 'bound to its space');
  await assert.rejects(fileMasterKey(join(dir, 'other')).unwrap('a', g.wrapped), 'another master key');
  await assert.rejects(m2.unwrap('a', 'kms:xx'), /not wrapped by the local/);
  // Through Crypt + the SQLite-like store.
  const ks = keyStore(['a2']);
  const v = await new Crypt(ks.s, m1).seal('a2', 'p', 'k', 'local');
  assert.equal(await new Crypt(ks.s, m2).open('a2', 'p', 'k', v), 'local');
});

test('bytesMasterKey opens what fileMasterKey wrapped with the same 32 bytes; parseMasterKey is strict', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crypt-')), p = join(dir, 'master.key');
  const g = await fileMasterKey(p).generate('a');
  const k = parseMasterKey(readFileSync(p, 'utf8'), p);
  assert.deepEqual(await bytesMasterKey(k).unwrap('a', g.wrapped), g.plain, 'the key moved out of the folder opens the data');
  const g2 = await bytesMasterKey(k).generate('b');
  assert.deepEqual(await fileMasterKey(p).unwrap('b', g2.wrapped), g2.plain, 'and back');
  await assert.rejects(bytesMasterKey(Buffer.alloc(32, 1)).unwrap('a', g.wrapped), 'another key');
  assert.throws(() => bytesMasterKey(Buffer.alloc(16)), /32 bytes/);
  for (const bad of ['', 'abc', Buffer.alloc(31).toString('base64'), Buffer.alloc(33).toString('base64'), Buffer.alloc(32).toString('hex'), Buffer.alloc(32).toString('base64url')])
    assert.throws(() => parseMasterKey(bad, 'X'), /X is not a 32-byte key/, JSON.stringify(bad));
});
