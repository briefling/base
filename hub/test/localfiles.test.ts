// hub/src/localfiles.ts with a Crypt: attachments sealed on disk with their space's data key, chunked so a byte range
// reads only its chunks; files written clear before stay readable; a wrong key, a moved or cut file never opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, truncateSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Crypt, bytesMasterKey, type KeyStore } from '../src/crypt.ts';
import { diskFiles, CHUNK, MAGIC } from '../src/localfiles.ts';

/** Wrapped data keys in memory, for the spaces that exist. */
function keyStore(spaces: string[]): KeyStore {
  const m = new Map<string, string>();
  return {
    async getSpaceKey(s) { return m.get(s) ?? null },
    async putSpaceKey(s, w) { if (!spaces.includes(s) || m.has(s)) return false; m.set(s, w); return true },
  };
}

function setup(master = randomBytes(32), keys = keyStore(['a', 'b'])) {
  const dir = mkdtempSync(join(tmpdir(), 'lf-'));
  const crypt = new Crypt(keys, bytesMasterKey(master));
  return { dir, crypt, keys, master, files: diskFiles(dir, 'http://h', 'sign', () => 1_000_000, crypt) };
}

const bytes = (n: number) => randomBytes(n);

test('sealed on disk: MAGIC then chunks, no clear text; read back whole, size = the plain size', async () => {
  const { dir, files } = setup();
  await files.putText!('x/a/m1/b.txt', 'a secret mail body');
  const disk = readFileSync(join(dir, 'x/a/m1/b.txt'));
  assert.ok(disk.subarray(0, MAGIC.length).equals(MAGIC));
  assert.ok(!disk.includes('secret'), 'no clear text on disk');
  assert.equal(await files.getText!('x/a/m1/b.txt'), 'a secret mail body');
  assert.equal(await files.size('x/a/m1/b.txt'), 'a secret mail body'.length);
  assert.equal(await files.getText!('x/a/none.txt'), null);
  assert.equal(await files.size('x/a/none.txt'), null);
});

test('chunk boundaries: empty, exactly one chunk, one chunk + 1, several; whole and streamed reads', async () => {
  const { files } = setup();
  for (const n of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 17]) {
    const b = bytes(n);
    await files.putText!(`f/a/n${n}`, b as unknown as string); // put takes bytes too (the upload path)
    assert.equal(await files.size(`f/a/n${n}`), n, `size ${n}`);
    assert.ok(Buffer.from((await files.getBytes!(`f/a/n${n}`))!).equals(b), `bytes ${n}`);
    const parts: Buffer[] = [];
    for await (const c of (await files.read!(`f/a/n${n}`))!) parts.push(Buffer.from(c));
    assert.ok(Buffer.concat(parts).equals(b), `stream ${n}`);
  }
});

test('writer (export zip): streamed chunks of any size, sealed, `.part` until end, plain total returned', async () => {
  const { dir, files } = setup();
  const b = bytes(2 * CHUNK + 5), w = files.writer!('z/a/x1.zip', 'application/zip');
  for (let at = 0; at < b.length; at += 7000) await w.write(b.subarray(at, at + 7000));
  assert.ok(statSync(join(dir, 'z/a/x1.zip.part')));
  assert.equal(await w.end(), b.length);
  assert.ok(Buffer.from((await files.getBytes!('z/a/x1.zip'))!).equals(b));
  assert.ok(readFileSync(join(dir, 'z/a/x1.zip')).subarray(0, MAGIC.length).equals(MAGIC));
});

test('a file written clear before (no MAGIC) is read as is, even with a Crypt', async () => {
  const { dir, files } = setup();
  mkdirSync(join(dir, 'f/a'), { recursive: true });
  writeFileSync(join(dir, 'f/a/old'), 'written by an older server');
  assert.equal(await files.getText!('f/a/old'), 'written by an older server');
  assert.equal(await files.size('f/a/old'), 'written by an older server'.length);
});

test('refused: another master key, the file under another key or space, a cut file, a flipped byte', async () => {
  const s = setup(), big = bytes(2 * CHUNK + 10);
  await s.files.putText!('f/a/f1', big as unknown as string);
  const p = (k: string) => join(s.dir, k);
  // Same files and wrapped keys, another master key: the space key does not unwrap.
  const other = diskFiles(s.dir, 'http://h', 'sign', () => 1_000_000, new Crypt(s.keys, bytesMasterKey(randomBytes(32))));
  await assert.rejects(other.getBytes!('f/a/f1'));
  // Moved under another key of the same space, or into another space: the AAD binds key and space.
  mkdirSync(join(s.dir, 'f/b'), { recursive: true });
  copyFileSync(p('f/a/f1'), p('f/a/f2')); copyFileSync(p('f/a/f1'), p('f/b/f1'));
  await s.files.putText!('f/b/seed', 'x'); // space b gets its data key
  await assert.rejects(s.files.getBytes!('f/a/f2'));
  await assert.rejects(s.files.getBytes!('f/b/f1'));
  // The last chunk cut off: the chunk before it is not marked last, so it does not open as the end.
  copyFileSync(p('f/a/f1'), p('f/a/f3'));
  truncateSync(p('f/a/f3'), MAGIC.length + 2 * (CHUNK + 29));
  await assert.rejects(s.files.getBytes!('f/a/f3'));
  // One flipped byte in the middle chunk.
  const d = readFileSync(p('f/a/f1')); d[MAGIC.length + CHUNK + 29 + 100] ^= 1; writeFileSync(p('f/a/f4'), d);
  await assert.rejects(s.files.getBytes!('f/a/f4'));
});

test('served: byte ranges across chunk boundaries read the right bytes; a bad file is not served', async () => {
  const s = setup(), b = bytes(3 * CHUNK + 100);
  await s.files.putText!('f/a/v1', b as unknown as string);
  const srv: Server = createServer((req, res) => { void s.files.serve(req, res, new URL(req.url!, 'http://h')) });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  try {
    const url = (await s.files.presignGet('f/a/v1', { id: 'v1', name: 'v.mp4', mime: 'video/mp4', size: b.length })).replace('http://h', `http://127.0.0.1:${port}`);
    const whole = await fetch(url);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-length'), String(b.length));
    assert.ok(Buffer.from(await whole.arrayBuffer()).equals(b));
    for (const [from, to] of [[0, 0], [CHUNK - 3, CHUNK + 3], [CHUNK, 2 * CHUNK - 1], [10, 3 * CHUNK + 99], [3 * CHUNK + 50, 3 * CHUNK + 99]]) {
      const r = await fetch(url, { headers: { Range: `bytes=${from}-${to}` } });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-range'), `bytes ${from}-${to}/${b.length}`);
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(b.subarray(from, to + 1)), `range ${from}-${to}`);
    }
    const tail = await fetch(url, { headers: { Range: 'bytes=-5' } });
    assert.ok(Buffer.from(await tail.arrayBuffer()).equals(b.subarray(b.length - 5)));
    assert.equal((await fetch(url, { headers: { Range: `bytes=${b.length}-` } })).status, 416);
    // Damaged on disk: the header check refuses it before anything is sent.
    writeFileSync(join(s.dir, 'f/a/v1'), Buffer.concat([MAGIC, Buffer.from('short')]));
    assert.equal((await fetch(url)).status, 500);
  } finally { srv.close() }
});

test('without a Crypt (the export test store): written clear, as before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lf-')), files = diskFiles(dir, 'http://h', 'k');
  await files.putText!('f/a/c', 'clear');
  assert.equal(readFileSync(join(dir, 'f/a/c'), 'utf8'), 'clear');
});
