import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { memStore } from './memstore.ts';
import { exporter, runExport, exportKey, safeName, skillMd, ZipStream } from '../src/export.ts';
import { exportPartsIn, EXPORT_KEEP_MS, EXPORT_LINK_S } from '../../protocol/export.ts';
import type { Deps, FileWriter } from '../src/router.ts';
import { diskFiles } from '../src/localfiles.ts';
import { mkdtempSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Files store in memory: objects as bytes, the writer collects its chunks (and can fail on demand). */
function memFiles(opts: { failAfter?: number } = {}) {
  const objs = new Map<string, Uint8Array>(), links: { key: string; seconds: number; name: string }[] = [], aborted: string[] = [];
  let writes = 0;
  return {
    objs, links, aborted,
    files: {
      presignPost: async () => ({ url: '', fields: {} }), presignGet: async (k: string) => `get:${k}`, size: async (k: string) => objs.get(k)?.length ?? null,
      remove: async (k: string) => { objs.delete(k) },
      async read(k: string) {
        const b = objs.get(k); if (!b) return null;
        return (async function* () { for (let i = 0; i < b.length; i += 3) yield b.slice(i, i + 3) })(); // small chunks: the stream path
      },
      writer(k: string): FileWriter {
        const parts: Uint8Array[] = [];
        return {
          async write(c) { if (opts.failAfter !== undefined && ++writes > opts.failAfter) throw new Error('s3 down'); parts.push(c) },
          async end() { const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length } objs.set(k, all); return all.length },
          async abort() { aborted.push(k) },
        };
      },
      presignFor: async (k: string, f: { name: string }, seconds: number) => { links.push({ key: k, seconds, name: f.name }); return `https://files/${k}?ttl=${seconds}` },
    },
  };
}

function world(fo: { failAfter?: number } = {}) {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'joachim', 'sam'], trusted: ['blair', 'joachim'], admins: ['sam'], defaultAgent: 'gaston', agents: ['gaston'],
    names: { blair: 'Blair Dalton' }, version: 1 };
  ms.subs.civic = [{ connId: 'c-blair', kind: 'human', principal: 'blair' }, { connId: 'c-sam', kind: 'human', principal: 'sam' }];
  const mf = memFiles(fo);
  const jobs: any[] = [], sent: { to: string; f: any }[] = [];
  let now = 1_795_000_000_000, n = 0;
  const deps = { store: ms.store, sender: { send: async (to: string, f: any) => { sent.push({ to, f }); return true } }, now: () => now, newId: () => `x${++n}`,
    files: mf.files, queueExport: async (j: any) => { jobs.push(j) } } as unknown as Deps;
  const send = async (who: string, f: any) => {
    const replies: any[] = [];
    try { await exporter.human(deps, { kind: 'human', id: who }, { client_id: 'c1', space: 'civic', ...f }, async r => { replies.push(r); return true }, `c-${who}`) }
    catch (e: any) { replies.push({ type: 'error', code: e.code }) }
    return replies.at(-1);
  };
  const thread = (id: string, extra: any = {}) => { ms.threads[id] = { id, space: 'civic', title: `Title ${id}`, owner: 'gaston', kind: 'thread', state: 'calm', updatedAt: now - 1000, version: 1, facts: {}, ...extra } };
  const msg = (thread: string, id: string, text: string, extra: any = {}) => { ms.msgs.push({ id, thread, author: { kind: 'human', id: 'blair' }, type: 'text', text, at: now - 5000, ...extra }) };
  return { ms, mf, deps, jobs, sent, send, thread, msg, tick: (ms_: number) => { now += ms_ } };
}

const unzip = (b: Uint8Array) => unzipSync(b);

test('exportPartsIn: known parts in order, files brings threads, junk refused', () => {
  assert.deepEqual(exportPartsIn(['skills', 'memory']), ['memory', 'skills']);
  assert.deepEqual(exportPartsIn(['files']), ['threads', 'files']);
  for (const bad of [[], ['x'], 'memory', null, ['memory', 'memory', 'memory', 'memory', 'memory']]) assert.equal(exportPartsIn(bad), null, JSON.stringify(bad));
});

test('export: leads only; one at a time per space; the job is queued', async () => {
  const w = world();
  assert.equal((await w.send('sam', { type: 'export.list' })).code, 'forbidden', 'a space admin who is not a lead');
  assert.equal((await w.send('stranger', { type: 'export.list' })).code, 'forbidden');
  assert.equal((await w.send('blair', { type: 'export.start', parts: ['nope'] })).code, 'bad_frame');
  const r = await w.send('blair', { type: 'export.start', parts: ['memory'], lang: 'fr' });
  assert.equal(r.type, 'export.list');
  assert.deepEqual(r.exports.map((x: any) => [x.id, x.state, x.parts]), [['x1', 'running', ['memory']]]);
  assert.deepEqual(w.jobs, [{ space: 'civic', id: 'x1' }]);
  assert.equal((await w.send('joachim', { type: 'export.start', parts: ['skills'] })).code, 'export_busy', 'another lead waits for the running one');
  assert.deepEqual((await w.send('joachim', { type: 'export.list' })).exports, [], "a lead lists their own exports only");
  w.tick(17 * 60_000);
  assert.equal((await w.send('blair', { type: 'export.list' })).exports[0].state, 'failed', 'a job that died is shown failed');
  assert.equal((await w.send('joachim', { type: 'export.start', parts: ['skills'] })).type, 'export.list', 'and blocks no more');
});

test('export: no job runner (or no files writer) = export_off', async () => {
  const w = world();
  delete (w.deps as any).queueExport;
  assert.equal((await w.send('blair', { type: 'export.start', parts: ['memory'] })).code, 'export_off');
});

test('runExport: memory, skills, conversations and media in one zip; hidden conversations and erased files left out; the lead is told', async () => {
  const w = world();
  w.ms.memory['civic|m1'] = { id: 'm1', space: 'civic', text: 'Deploy once at the end.', kind: 'rule', title: 'Deploys', sources: ['thread t1'], author: 'gaston', thread: 't1', by: 'blair', at: 1, status: 'published', gate: 'manual', tags: ['deploy'], version: 1 };
  w.ms.items['civic|SKILL#s1'] = { id: 's1', space: 'civic', name: 'deploy-prod', description: 'Use when: deploying', text: '# Steps\n1. go', sources: [], author: 'gaston', thread: '', by: 'blair', at: 2, status: 'published', version: 1 };
  w.ms.items['civic|SKILL#s0'] = { id: 's0', space: 'civic', name: 'old', description: 'd', text: 'x', sources: [], author: 'gaston', thread: '', by: 'blair', at: 1, status: 'archived', version: 1 };
  w.thread('t1', { title: 'Export du space' });
  w.msg('t1', 'm01', 'Hello **world**', { files: [{ id: 'f1', name: '../../etc/passwd photo.png', mime: 'image/png', size: 5 }] });
  w.msg('t1', 'm02', 'gone', { deleted: { at: 1, by: 'blair' }, files: [{ id: 'f2', name: 'secret.pdf', mime: 'application/pdf', size: 3 }] });
  w.msg('t1', 'm03', 'missing file', { files: [{ id: 'f3', name: 'lost.txt', mime: 'text/plain', size: 3 }] });
  w.thread('hidden', { memoryReview: true, kind: 'topic' });
  // DynamoDB's index rows carry no memoryReview (projection): listed like any other thread there.
  w.ms.store.listThreads = async (s: string) => Object.values(w.ms.threads).filter((f: any) => f.space === s).map((f: any) => ({ id: f.id, space: f.space, title: f.title, updatedAt: f.updatedAt } as any));
  w.msg('hidden', 'h1', 'the memory agent backstage');
  w.ms.summaries.t1 = { thread: 't1', at: 1, status: 'Shipped.', decisions: ['Zip per space'], next_steps: [], waiting_on: null };
  w.mf.objs.set('f/civic/f1', new Uint8Array([1, 2, 3, 4, 5]));
  w.mf.objs.set('f/civic/f2', new Uint8Array([9, 9, 9]));
  await w.send('blair', { type: 'export.start', parts: ['memory', 'skills', 'threads', 'files'], lang: 'fr' });
  const r = await runExport(w.deps, w.jobs[0]);
  assert.equal(r.result, 'ready');
  assert.deepEqual([r.threads, r.files, r.skipped], [1, 1, 1]);
  const z = unzip(w.mf.objs.get(exportKey('civic', 'x1'))!);
  const names = Object.keys(z).sort();
  const conv = names.find(n => n.startsWith('conversations/') && n.endsWith('.md') && !n.endsWith('README.md'))!;
  assert.match(conv, /^conversations\/\d{4}-\d{2}-\d{2}-export-du-space-t1\.md$/);
  const media = 'media/f1--..-etc-passwd photo.png'; // one segment under media/: no path escape
  assert.deepEqual(names, ['README.md', conv, conv.replace(/\.md$/, '.json'), 'conversations/README.md', media,
    'memory/README.md', 'memory/memory.json', 'skills/deploy-prod/SKILL.md', 'skills/skills.json', 'space.json'].sort());
  assert.deepEqual([...z[media]], [1, 2, 3, 4, 5], 'the bytes, streamed');
  assert.ok(!names.some(n => n.includes('secret')), "an erased message's file stays out");
  assert.ok(!Object.values(z).some(b => strFromU8(b).includes('backstage')), "the memory agent's hidden conversation stays out");
  const md = strFromU8(z[conv]);
  assert.match(md, /^# Export du space/);
  assert.match(md, /\*\*Blair Dalton\*\* · /, 'display names');
  assert.match(md, /Hello \*\*world\*\*/);
  assert.match(md, /_\(message supprimé\)_/);
  assert.ok(!md.includes('gone'), "an erased message's text stays out of the Markdown");
  assert.match(md, /Synthèse[\s\S]*Shipped\.[\s\S]*Zip per space/);
  assert.match(md, /📎 \[\.\.\/\.\.\/etc\/passwd photo\.png\]\(\.\.\/media\/f1-/);
  const json = JSON.parse(strFromU8(z[conv.replace(/\.md$/, '.json')]));
  assert.deepEqual(json.messages.map((m: any) => m.id), ['m01', 'm02', 'm03'], 'raw JSON: every message, oldest first');
  assert.equal(strFromU8(z['skills/deploy-prod/SKILL.md']), skillMd({ name: 'deploy-prod', description: 'Use when: deploying', text: '# Steps\n1. go' }));
  assert.equal(JSON.parse(strFromU8(z['skills/skills.json'])).length, 2, 'every version in the raw JSON');
  assert.match(strFromU8(z['memory/README.md']), /## Deploys \(`m1`\)[\s\S]*Deploy once at the end\./);
  const readme = strFromU8(z['README.md']);
  assert.match(readme, /Exporté le .* par Blair Dalton/);
  assert.match(readme, /media\/f3-lost\.txt/, 'what was left out is listed');
  assert.match(readme, /Jamais dans cet export : les secrets, les seeds TOTP/);
  const done = w.sent.filter(x => x.f.type === 'export.done');
  assert.deepEqual(done.map(x => [x.to, x.f.export.state]), [['c-blair', 'ready']], "the lead's connections only");
  // The link: 15 minutes, the lead who exported only.
  assert.equal((await w.send('joachim', { type: 'export.link', id: 'x1' })).code, 'not_found');
  const l = await w.send('blair', { type: 'export.link', id: 'x1' });
  assert.equal(l.url, `https://files/z/civic/x1.zip?ttl=${EXPORT_LINK_S}`);
  assert.equal(EXPORT_LINK_S, 900);
  assert.match(l.name, /^civic-export-\d{4}-\d{2}-\d{2}\.zip$/);
});

test('runExport: only the parts asked; English by default', async () => {
  const w = world();
  w.thread('t1'); w.msg('t1', 'm1', 'hi');
  await w.send('blair', { type: 'export.start', parts: ['memory'] });
  await runExport(w.deps, w.jobs[0]);
  const z = unzip(w.mf.objs.get(exportKey('civic', 'x1'))!);
  assert.deepEqual(Object.keys(z).sort(), ['README.md', 'memory/README.md', 'memory/memory.json', 'space.json']);
  assert.match(strFromU8(z['README.md']), /^# Export of Civic/);
});

test('runExport: conversations without files: the attachment named, not copied', async () => {
  const w = world();
  w.thread('t1'); w.msg('t1', 'm1', 'see', { files: [{ id: 'f1', name: 'a.png', mime: 'image/png', size: 1 }] });
  w.mf.objs.set('f/civic/f1', new Uint8Array([7]));
  await w.send('blair', { type: 'export.start', parts: ['threads'] });
  await runExport(w.deps, w.jobs[0]);
  const z = unzip(w.mf.objs.get(exportKey('civic', 'x1'))!);
  assert.ok(!Object.keys(z).some(n => n.startsWith('media/')));
  assert.match(strFromU8(z[Object.keys(z).find(n => /conversations\/.*t1\.md$/.test(n))!]), /📎 a\.png \(not included\)/);
});

test('runExport: a write failure aborts the upload and marks it failed; a lead demoted meanwhile gets nothing', async () => {
  const w = world({ failAfter: 0 });
  w.thread('t1'); w.msg('t1', 'm1', 'hi');
  await w.send('blair', { type: 'export.start', parts: ['threads'] });
  assert.equal((await runExport(w.deps, w.jobs[0])).result, 'failed');
  assert.deepEqual(w.mf.aborted, ['z/civic/x1.zip']);
  assert.equal((await w.send('blair', { type: 'export.list' })).exports[0].state, 'failed');
  assert.equal((await runExport(w.deps, w.jobs[0])).result, 'skipped', 'a redelivery does nothing');
  const v = world();
  await v.send('blair', { type: 'export.start', parts: ['memory'] });
  v.ms.spaces.civic.trusted = ['joachim'];
  assert.equal((await runExport(v.deps, v.jobs[0])).result, 'failed');
  assert.ok(!v.mf.objs.has('z/civic/x1.zip'), 'nothing written');
});

test('export: past a day (or beyond 5) an export goes, with its zip', async () => {
  const w = world();
  await w.send('blair', { type: 'export.start', parts: ['memory'] });
  await runExport(w.deps, w.jobs[0]);
  assert.ok(w.mf.objs.has('z/civic/x1.zip'));
  w.tick(EXPORT_KEEP_MS + 1);
  assert.deepEqual((await w.send('blair', { type: 'export.list' })).exports, []);
  assert.ok(!w.mf.objs.has('z/civic/x1.zip'), 'zip removed');
  assert.equal((await w.send('blair', { type: 'export.link', id: 'x1' })).code, 'not_found');
});

test('safeName: never a separator nor a leading dot', () => {
  assert.equal(safeName('../../etc/passwd'), '-..-etc-passwd');
  for (const s of ['..', '/', 'a\\b', 'x\u0000y', '.hidden']) { const n = safeName(s); assert.ok(!n.includes('/') && !n.includes('\\') && !n.startsWith('.'), `${s} -> ${n}`) }
});

test('ZipStream: a big file in many chunks round-trips', async () => {
  const parts: Uint8Array[] = [];
  const z = new ZipStream({ write: async c => { parts.push(c) }, end: async () => parts.reduce((n, p) => n + p.length, 0), abort: async () => {} });
  const big = new Uint8Array(3_000_000).map((_, i) => i % 251);
  await z.stream('media/big.bin', (async function* () { for (let i = 0; i < big.length; i += 65536) yield big.slice(i, i + 65536) })(), 0);
  await z.text('a.md', 'é'.repeat(10), 0);
  const size = await z.end();
  const all = new Uint8Array(size); let o = 0; for (const p of parts) { all.set(p, o); o += p.length }
  const u = unzipSync(all);
  assert.deepEqual(u['media/big.bin'], big);
  assert.equal(strFromU8(u['a.md']), 'é'.repeat(10));
});

test('standalone disk files: the zip written as `.part` then renamed, an attachment streamed back, a link with its own validity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bx-')), df = diskFiles(dir, 'http://h', 'k', () => 1_000_000);
  await df.putText!('f/civic/f1', 'hello');
  const z = new ZipStream(df.writer!('z/civic/x1.zip', 'application/zip'));
  await z.stream('media/f1-a.txt', (await df.read!('f/civic/f1'))!, 0);
  assert.ok(existsSync(join(dir, 'z/civic/x1.zip.part')) && !existsSync(join(dir, 'z/civic/x1.zip')), 'never a half-written zip under its key');
  const n = await z.end();
  const b = await readFile(join(dir, 'z/civic/x1.zip'));
  assert.equal(b.length, n);
  assert.equal(strFromU8(unzipSync(new Uint8Array(b))['media/f1-a.txt']), 'hello');
  assert.equal(await df.read!('f/civic/none'), null);
  const url = new URL(await df.presignFor!('z/civic/x1.zip', { id: 'x1', name: 'civic.zip', mime: 'application/zip', size: n }, 900));
  assert.equal(url.searchParams.get('e'), String(1000 + 900));
  const w = df.writer!('z/civic/x2.zip', 'application/zip'); await w.write(new Uint8Array([1])); await w.abort();
  assert.ok(!existsSync(join(dir, 'z/civic/x2.zip.part')) && !existsSync(join(dir, 'z/civic/x2.zip')), 'abort leaves nothing');
});
