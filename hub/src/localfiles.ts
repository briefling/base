// Standalone server's attachments (hub/src/server.ts): the `Files` of the S3 bucket, on disk under the data folder.
// Same contract as the presigned S3 form and GET (hub/src/aws.ts): the hub signs, with the server key, an upload
// form bound to one key, type and maximum size (5 min), and read URLs bound to one key, served type and disposition
// (10 min). The browser posts the form to /files/upload (multipart parsed by the platform's Request.formData()) and
// reads /files/get/<key>. Read responses carry nosniff and a sandbox CSP: an uploaded HTML file never runs here.
// With a `Crypt` (the server always gives it), every file is written sealed with its space's data key (the second
// segment of its key): MAGIC, then 64 KiB chunks each sealed by hub/src/crypt.ts, AAD = key + chunk index + « last »
// mark, so a chunk moved, reordered, cut off or put under another key does not open, and a byte range reads only its
// chunks. A file without MAGIC is one written before (clear): read as is.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join } from 'node:path';
import { MAX_VIDEO_BYTES, MAX_FILE_BYTES, type FileRef } from '../../protocol/frames.ts';
import { servedAs, type Files, type Site } from './router.ts';
import { pinFileOk } from '../../protocol/pinapp.ts';
import { openBytesWith, sealBytesWith, SEALED_OVERHEAD, type Crypt } from './crypt.ts';

const KEY_RE = /^[a-z]{1,8}(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}){1,4}$/; // f/<space>/<id>, x/<space>/<xid>/<id>.txt (never a dot first: no `..`)
const UPLOAD_S = 300, READ_S = 600;
const MAX_BODY = Math.max(MAX_VIDEO_BYTES, MAX_FILE_BYTES) + 64 * 1024; // form fields around the file

/** The request body, refused past its declared length (a lying client cannot make the parser buffer more). */
async function* capped(req: IncomingMessage, max: number) {
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('body too long'); yield c as Buffer }
}

export const MAGIC = Buffer.from('\0BRFSEAL', 'latin1');
export const CHUNK = 64 * 1024;
const SEALED_CHUNK = CHUNK + SEALED_OVERHEAD;
/** The space of a file key: its second segment (f/<space>/…, x/<space>/…, z/<space>/…). */
const spaceOf = (k: string) => k.split('/')[1];
const aadOf = (k: string, i: number, last: boolean) => [`FILE:${k}`, `${i}${last ? '.' : ''}`] as const;

type DataKeys = Pick<Crypt, 'dataKey'>;

/** Seals the chunks of one file, pushed in order; the last one (possibly empty, never empty otherwise) is marked. */
function sealer(keys: DataKeys, k: string) {
  let buf: Buffer[] = [], held = 0, i = 0, key: Buffer | null = null;
  const one = async (plain: Buffer, last: boolean) => {
    key ??= await keys.dataKey(spaceOf(k), true);
    return sealBytesWith(key, spaceOf(k), ...aadOf(k, i++, last), plain);
  };
  return {
    /** The sealed chunks this data completes (one is held back until more data or `end` says whether it is the last). */
    async push(data: Uint8Array): Promise<Buffer[]> {
      buf.push(Buffer.from(data)); held += data.length;
      const out: Buffer[] = [];
      if (held <= CHUNK) return out;
      let all = Buffer.concat(buf);
      while (all.length > CHUNK) { out.push(await one(all.subarray(0, CHUNK), false)); all = all.subarray(CHUNK) }
      buf = [all]; held = all.length;
      return out;
    },
    async end(): Promise<Buffer> { return one(Buffer.concat(buf), true) },
  };
}

/** A file on disk opened for reading: its plain size and a byte range of its plain content, chunk by chunk. `range`
 *  closes the file once read (or stopped); `close` when no range is read. */
interface Opened { size: number; range(start: number, last: number): AsyncGenerator<Buffer>; close(): Promise<void> }

async function openAt(p: string, k: string, keys: DataKeys | undefined): Promise<Opened | null> {
  let fh: FileHandle;
  try { fh = await open(p, 'r') } catch (e: any) { if (e?.code === 'ENOENT') return null; throw e }
  try {
    const disk = (await fh.stat()).size, head = Buffer.alloc(MAGIC.length);
    const sealed = disk >= MAGIC.length && (await fh.read(head, 0, MAGIC.length, 0)).bytesRead === MAGIC.length && head.equals(MAGIC);
    if (!sealed) return { size: disk, range: plainRange(fh), close: () => fh.close() };
    const body = disk - MAGIC.length, n = Math.ceil(body / SEALED_CHUNK);
    if (!keys || n < 1 || body - (n - 1) * SEALED_CHUNK < SEALED_OVERHEAD) throw new Error('crypt: bad sealed file');
    return { size: body - n * SEALED_OVERHEAD, range: sealedRange(fh, k, n, body, await keys.dataKey(spaceOf(k), false)), close: () => fh.close() };
  } catch (e) { await fh.close(); throw e }
}

const plainRange = (fh: FileHandle) => async function* (start: number, last: number) {
  try {
    for (let at = start; at <= last; at += CHUNK) {
      const b = Buffer.alloc(Math.min(CHUNK, last - at + 1));
      const { bytesRead } = await fh.read(b, 0, b.length, at);
      if (!bytesRead) break;
      yield b.subarray(0, bytesRead);
    }
  } finally { await fh.close() }
};

const sealedRange = (fh: FileHandle, k: string, n: number, body: number, key: Buffer) => async function* (start: number, last: number) {
  try {
    for (let i = Math.floor(start / CHUNK); i <= Math.floor(last / CHUNK) && i < n; i++) {
      const b = Buffer.alloc(Math.min(SEALED_CHUNK, body - i * SEALED_CHUNK));
      await fh.read(b, 0, b.length, MAGIC.length + i * SEALED_CHUNK);
      const plain = openBytesWith(key, spaceOf(k), ...aadOf(k, i, i === n - 1), b);
      yield plain.subarray(Math.max(0, start - i * CHUNK), last - i * CHUNK + 1);
    }
  } finally { await fh.close() }
};

async function collect(it: AsyncIterable<Buffer>): Promise<Buffer> { const parts: Buffer[] = []; for await (const c of it) parts.push(c); return Buffer.concat(parts) }

export interface DiskFiles extends Files {
  /** Answers /files/upload and /files/get/*; false when the path is not one of them. */
  serve(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
}

/** `keys`: the space data keys files are sealed with (the server's Crypt); without them, files are written clear. */
export function diskFiles(dir: string, base: string, key: string, now: () => number = Date.now, keys?: DataKeys): DiskFiles {
  const sign = (s: string) => createHmac('sha256', key).update(s).digest('base64url');
  const ok = (got: string, want: string) => got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
  const path = (k: string) => { if (!KEY_RE.test(k)) throw new Error('bad file key'); return join(dir, k) };
  const put = async (k: string, data: Uint8Array | string) => {
    const p = path(k);
    let out: Uint8Array | string = data;
    if (keys) { const s = sealer(keys, k); out = Buffer.concat([MAGIC, ...await s.push(Buffer.from(data)), await s.end()]) }
    await mkdir(dirname(p), { recursive: true });
    await writeFile(`${p}.part`, out);
    await rename(`${p}.part`, p); // never a half-written file under the key
  };
  const opened = (k: string) => openAt(path(k), k, keys);
  const end = (res: ServerResponse, status: number, text = '') => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text) };

  async function upload(req: IncomingMessage, res: ServerResponse) {
    const len = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(len) || len <= 0) return end(res, 411);
    if (len > MAX_BODY) return end(res, 413);
    let form: FormData;
    try {
      form = await new Request('http://local/', { method: 'POST', headers: { 'content-type': String(req.headers['content-type'] ?? '') },
        body: Readable.toWeb(Readable.from(capped(req, len))) as ReadableStream, duplex: 'half' } as RequestInit).formData();
    } catch { return end(res, 400) }
    const [k, mime, size, exp, sig, file] = ['key', 'Content-Type', 'size', 'exp', 'sig', 'file'].map(n => form.get(n));
    if (typeof k !== 'string' || typeof mime !== 'string' || typeof size !== 'string' || typeof exp !== 'string' || typeof sig !== 'string' || !(file instanceof Blob))
      return end(res, 400);
    if (!ok(sig, sign(`up|${k}|${mime}|${size}|${exp}`)) || Number(exp) * 1000 <= now()) return end(res, 403);
    // The policy of the S3 form: declared size as the cap (content-length-range 1..size), declared type.
    if (file.size < 1 || file.size > Number(size)) return end(res, 400, 'size');
    await put(k, new Uint8Array(await file.arrayBuffer()));
    res.writeHead(204).end();
  }

  async function read(req: IncomingMessage, res: ServerResponse, url: URL) {
    const k = decodeURIComponent(url.pathname.slice('/files/get/'.length));
    const [t, d, e, s] = ['t', 'd', 'e', 's'].map(n => url.searchParams.get(n) ?? '');
    if (!KEY_RE.test(k) || !ok(s, sign(`get|${k}|${t}|${d}|${e}`)) || Number(e) * 1000 <= now()) return end(res, 403);
    let f: Opened | null;
    try { f = await opened(k) } catch { return end(res, 500) }
    if (!f) return end(res, 404);
    const size = f.size;
    const head = { 'Content-Type': t, 'Content-Disposition': d, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=600',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Accept-Ranges': 'bytes' };
    // One byte range (the audio and video players ask for them); anything else gets the whole file.
    const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (r && (r[1] || r[2])) {
      const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2])), last = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
      if (start > last || start >= size) { await f.close(); res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end(); return }
      res.writeHead(206, { ...head, 'Content-Length': last - start + 1, 'Content-Range': `bytes ${start}-${last}/${size}` });
      return send(req, res, f, start, last);
    }
    res.writeHead(200, { ...head, 'Content-Length': size });
    return send(req, res, f, 0, size - 1);
  }
  // A chunk that does not open once the headers are sent: the response is cut (the client sees a short body).
  const send = async (req: IncomingMessage, res: ServerResponse, f: Opened, start: number, last: number) => {
    if (req.method === 'HEAD') { await f.close(); res.end(); return }
    await pipeline(Readable.from(f.range(start, last)), res).catch(() => { res.destroy() });
  };

  const readUrl = (k: string, f: FileRef, seconds: number) => {
    path(k);
    const { type, disposition } = servedAs(f), e = String(Math.floor(now() / 1000) + seconds);
    const q = new URLSearchParams({ t: type, d: disposition, e, s: sign(`get|${k}|${type}|${disposition}|${e}`) });
    return `${base}/files/get/${k}?${q}`;
  };
  return {
    async presignPost(k, mime, size) {
      path(k);
      const exp = String(Math.floor(now() / 1000) + UPLOAD_S);
      // Field names of the S3 form the client already posts (`Content-Type` included); the file goes last.
      return { url: `${base}/files/upload`, fields: { key: k, 'Content-Type': mime, size: String(size), exp, sig: sign(`up|${k}|${mime}|${size}|${exp}`) } };
    },
    presignGet: async (k, f) => readUrl(k, f, READ_S),
    presignFor: async (k, f, seconds) => readUrl(k, f, seconds),
    // Export (hub/src/export.ts): an attachment as a stream, the zip written to `<key>.part` then renamed.
    async read(k) { const f = await opened(k); return f && f.range(0, f.size - 1) },
    writer(k) {
      const p = path(k), s = keys ? sealer(keys, k) : null;
      let out: ReturnType<typeof createWriteStream> | null = null, total = 0;
      const start = async () => {
        if (!out) {
          await mkdir(dirname(p), { recursive: true }); out = createWriteStream(`${p}.part`);
          // The stream opens its file asynchronously: wait for it, so the `.part` exists once a write returned.
          const o = out; await new Promise<void>((ok, ko) => { o.once('open', () => ok()); o.once('error', ko) });
          if (s) await put1(out, MAGIC);
        }
        return out;
      };
      const put1 = (o: NonNullable<typeof out>, b: Uint8Array) => o.write(b) ? Promise.resolve() : new Promise<void>(r => o.once('drain', () => r()));
      return {
        async write(chunk) { const o = await start(); total += chunk.length; for (const b of s ? await s.push(chunk) : [chunk]) await put1(o, b) },
        async end() {
          const o = await start();
          if (s) await put1(o, await s.end());
          await new Promise<void>((ok, ko) => { o.once('error', ko); o.end(ok) }); await rename(`${p}.part`, p); return total;
        },
        async abort() { out?.destroy(); await rm(`${p}.part`, { force: true }) },
      };
    },
    async size(k) { const f = await opened(k); if (f) await f.close(); return f?.size ?? null },
    async remove(k) { await rm(path(k), { force: true }) },
    async putText(k, text) { await put(k, text) },
    async getText(k) { const f = await opened(k); return f && (await collect(f.range(0, f.size - 1))).toString('utf8') },
    async getBytes(k) { const f = await opened(k); return f && new Uint8Array(await collect(f.range(0, f.size - 1))) },
    async serve(req, res, url) {
      if (url.pathname === '/files/upload' && req.method === 'POST') { await upload(req, res); return true }
      if (url.pathname.startsWith('/files/get/') && (req.method === 'GET' || req.method === 'HEAD')) { await read(req, res, url); return true }
      return false;
    },
  };
}

/** Standalone server's public site files (the pinned applets' manifests and icons, hub/src/pinapp.ts), on disk under
 *  `dir`: the hub writes them like the S3 site bucket, `serve` answers `GET /a/<token>/<file>` (pinFileOk keys only). */
export function diskSite(dir: string): Site & { serve(res: ServerResponse, path: string, headers: Record<string, string>): Promise<boolean> } {
  const at = (k: string) => { if (!pinFileOk(k)) throw new Error('bad site key'); return join(dir, k) };
  return {
    async put(k, body, _type) {
      const p = at(k);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(`${p}.part`, body);
      await rename(`${p}.part`, p);
    },
    async remove(k) { await rm(at(k), { force: true }) },
    async serve(res, path, headers) {
      const k = path.slice(1);
      if (!pinFileOk(k)) return false;
      let body: Buffer;
      try { body = await readFile(join(dir, k)) } catch { res.writeHead(404, headers).end(); return true }
      res.writeHead(200, { ...headers, 'Content-Type': k.endsWith('.png') ? 'image/png' : 'application/manifest+json', 'Cache-Control': 'public, max-age=300' }).end(body);
      return true;
    },
  };
}
