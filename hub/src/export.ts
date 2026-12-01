// Export of a space (Settings › Export, its leads; protocol/export.ts): one zip, made on demand by a background job
// (Export Lambda on the team hub, in-process on a standalone server) and written as it goes: every file is added to the
// zip on the fly (fflate) and the zip goes to the files store in parts (S3 multipart), nothing is held whole in memory.
// Content: Markdown to read + the raw JSON beside it, skills as `skills/<name>/SKILL.md` folders (the open format Claude
// Code and Hermes read), attachments under `media/`. Only what the lead who exports may read: the memory agent's hidden
// conversations stay out; secrets, TOTP seeds and mail exchanges are never read here. Reads go through the Store, so the
// SQLite of a standalone server exports the same way.
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { HubFrame, Message, Principal, PublicThread, Reaction, ThreadSummary } from '../../protocol/frames.ts';
import type { MemoryEntry } from '../../protocol/memory.ts';
import type { SpaceSkill } from '../../protocol/skills.ts';
import { EXPORT_KEEP_MS, EXPORT_LINK_S, EXPORT_LIST_MAX, EXPORT_RUN_MS, exportFileName, exportPartsIn, type ExportInfo } from '../../protocol/export.ts';
import { fileKey, id, memberSpace, need, publicThread, str, type Deps, type FileWriter, type Space } from './router.ts';
import { listSkills } from './skills.ts';
import type { HubModule } from './modules.ts';
import { visibleTo } from './access.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
type Lang = 'fr' | 'en';
/** As stored (`SPACE#<s>` / `EXPORT#<id>`): what the lead sees + the language of the Markdown. */
type StoredExport = ExportInfo & { lang: Lang; version: number };
export type ExportJob = { space: string; id: string };

const KIND = 'EXPORT';
export const exportKey = (space: string, x: string) => `z/${space}/${x}.zip`;
const ZIP_MIME = 'application/zip';
const PAGE = 200;                         // messages read per query
const MEDIA_BUDGET_MS = 12 * 60_000;      // attachments added until then: the Lambda stops at 15 min, the end must fit
const ZIP_MAX = 3_500_000_000;            // fflate writes no zip64: well under the 4 GiB offsets of a plain zip
const infoOf = ({ lang: _l, version: _v, ...x }: StoredExport): ExportInfo => x;

// ---------------------------------------------------------------- the zip, streamed

/** A zip entry's date: fflate throws outside 1980-2099 (a missing or bogus `at` must not fail the export). */
const zipDate = (at: number) => Math.min(Math.max(Number.isFinite(at) ? at : 0, Date.UTC(1980, 0, 2)), Date.UTC(2099, 11, 30));

/** A zip written to `out` as it is built: `text` deflates a file, `stream` stores one already compressed (media). */
export class ZipStream {
  private q: Uint8Array[] = [];
  private err: Error | null = null;
  private zip: Zip;
  written = 0;
  private out: FileWriter;
  constructor(out: FileWriter) {
    this.out = out;
    this.zip = new Zip((e, d) => { if (e) this.err = e; else if (d.length) { this.q.push(d); this.written += d.length } });
  }
  private async drain() {
    if (this.err) throw this.err;
    while (this.q.length) await this.out.write(this.q.shift()!);
  }
  async text(path: string, s: string, mtime: number) {
    const f = new ZipDeflate(path, { level: 6 }); f.mtime = zipDate(mtime);
    this.zip.add(f); f.push(new TextEncoder().encode(s), true);
    await this.drain();
  }
  async stream(path: string, chunks: AsyncIterable<Uint8Array>, mtime: number) {
    const f = new ZipPassThrough(path); f.mtime = zipDate(mtime);
    this.zip.add(f);
    for await (const c of chunks) { f.push(c); await this.drain() }
    f.push(new Uint8Array(0), true);
    await this.drain();
  }
  async end(): Promise<number> { this.zip.end(); await this.drain(); return this.out.end() }
}

// ---------------------------------------------------------------- Markdown

const L = {
  fr: { title: 'Export de', on: 'Exporté le', by: 'par', parts: 'Contenu', memory: 'Mémoire projet', skills: 'Skills', threads: 'Conversations', files: 'Pièces jointes',
    entries: 'entrées', published: 'skills publiées', conv: 'conversations', media: 'pièces jointes', left: 'non incluses (fichier absent ou limite de taille ou de temps)',
    never: "Jamais dans cet export : les secrets, les seeds TOTP, les échanges mail, les conversations cachées de l'agent mémoire.",
    raw: 'JSON brut à côté de chaque page', deleted: 'message supprimé', summary: 'Synthèse', decisions: 'Décisions', next: 'Prochaines étapes', waiting: 'En attente de',
    status: 'Statut', kind: 'Type', tags: 'Tags', author: 'Auteur', sources: 'Sources', topic: 'Sujet', thread: 'Chantier', archived: 'archivé', date: 'Date', notIncluded: 'non incluse' },
  en: { title: 'Export of', on: 'Exported on', by: 'by', parts: 'Content', memory: 'Project memory', skills: 'Skills', threads: 'Conversations', files: 'Attachments',
    entries: 'entries', published: 'published skills', conv: 'conversations', media: 'attachments', left: 'left out (file missing, or size or time limit)',
    never: "Never in this export: secrets, TOTP seeds, mail exchanges, the memory agent's hidden conversations.",
    raw: 'raw JSON beside each page', deleted: 'message deleted', summary: 'Summary', decisions: 'Decisions', next: 'Next steps', waiting: 'Waiting on',
    status: 'Status', kind: 'Kind', tags: 'Tags', author: 'Author', sources: 'Sources', topic: 'Topic', thread: 'Thread', archived: 'archived', date: 'Date', notIncluded: 'not included' },
} as const;
type Words = typeof L[Lang];

const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
/** One path segment: no separator, no control character, no leading dot (never `..`), at most `max` characters. */
export const safeName = (s: string, max = 80) =>
  s.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, max).trim() || 'file';
const slug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
/** A Markdown link target: each segment URL-encoded (spaces, parentheses). */
const href = (path: string) => path.split('/').map(p => p === '..' ? p : encodeURIComponent(p)).join('/');
const personOf = (s: Space) => (a: Message['author'] | string) => {
  const x = typeof a === 'string' ? a : a.id;
  return typeof a !== 'string' && a.kind === 'system' ? 'briefling' : s.names?.[x] || x;
};

export const threadFile = (t: PublicThread, first: number) => `${day(first)}-${slug(t.title) || 'conversation'}-${t.id}`;
export const mediaPath = (f: { id: string; name: string }) => `media/${f.id}-${safeName(f.name)}`;

export function threadMd(t: PublicThread, msgs: Message[], summary: ThreadSummary | null, who: (a: Message['author'] | string) => string, w: Words, withFiles: boolean): string {
  const out = [`# ${t.title}`, '', `- ${w.kind}: ${t.kind === 'topic' ? w.topic : w.thread}${t.archived ? ` (${w.archived})` : ''} · ${w.status}: ${t.state} · ${w.author}: ${who(t.owner)}`, ''];
  if (summary) {
    out.push(`## ${w.summary}`, '', summary.status, '');
    if (summary.decisions.length) out.push(`**${w.decisions}**`, '', ...summary.decisions.map(d => `- ${d}`), '');
    if (summary.next_steps.length) out.push(`**${w.next}**`, '', ...summary.next_steps.map(n => `- ${n.who}: ${n.what}`), '');
    if (summary.waiting_on) out.push(`**${w.waiting}**: ${summary.waiting_on}`, '');
  }
  for (const m of msgs) {
    out.push('---', '', `**${who(m.author)}** · ${when(m.at)}${m.type !== 'text' ? ` · _${m.type}_` : ''}`, '');
    if (m.deleted) { out.push(`_(${w.deleted})_`, ''); continue }
    if (m.text.trim()) out.push(m.text.trim(), '');
    if (m.ask?.options?.length) out.push(...m.ask.options.map(o => `- ${o}`), '');
    for (const f of m.files ?? []) out.push(withFiles ? `📎 [${f.name}](${href(`../${mediaPath(f)}`)})` : `📎 ${f.name} (${w.notIncluded})`);
    if (m.files?.length) out.push('');
  }
  return out.join('\n');
}

export function memoryMd(entries: MemoryEntry[], w: Words, who: (a: string) => string): string {
  const order = ['published', 'pending', 'archived', 'rejected'];
  const sorted = [...entries].sort((a, b) => (order.indexOf(a.status) - order.indexOf(b.status)) || b.at - a.at);
  const out = [`# ${w.memory}`, ''];
  for (const e of sorted) {
    out.push(`## ${e.title || e.text.split('\n')[0].slice(0, 80)} (\`${e.id}\`)`, '',
      `- ${w.kind}: ${e.kind} · ${w.status}: ${e.status} · ${w.author}: ${who(e.author)} · ${w.date}: ${when(e.at)}${e.tags?.length ? ` · ${w.tags}: ${e.tags.join(', ')}` : ''}`, '', e.text, '');
    if (e.sources.length) out.push(`${w.sources}:`, ...e.sources.map(s => `- ${s}`), '');
  }
  return out.join('\n');
}

/** A published skill as its SKILL.md: frontmatter `name` + `description` (JSON-quoted: valid YAML), then its text. */
export const skillMd = (s: Pick<SpaceSkill, 'name' | 'description' | 'text'>) => `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.text.trim()}\n`;

// ---------------------------------------------------------------- the job

const lead = (s: Space, who: string) => !s.archived && s.trusted.includes(who) && s.members.includes(who);

/** Every message of a thread, oldest first (pages of PAGE read backwards). */
async function allMessages(deps: Deps, thread: string): Promise<Message[]> {
  const pages: Message[][] = [];
  let before: string | undefined;
  for (;;) {
    const page = await deps.store.lastMessages(thread, PAGE, before);
    pages.unshift(page);
    if (page.length < PAGE) break;
    before = page[0].id;
  }
  return pages.flat();
}

/** Tells the lead's open connections in the space that their export ended (ready or failed). */
async function tellLead(deps: Deps, x: StoredExport) {
  const subs = (await deps.store.listSubs(x.space)).filter(s => s.kind === 'human' && s.principal === x.by);
  for (const s of subs) await deps.sender.send(s.connId, { v: 2, type: 'export.done', space: x.space, export: infoOf(x) }).catch(() => false);
}

async function finish(deps: Deps, x: StoredExport, patch: Partial<ExportInfo>) {
  const next: StoredExport = { ...x, ...patch, done: deps.now(), version: x.version + 1 };
  await deps.store.putItem(x.space, KIND, next, x.version);
  await tellLead(deps, next);
  return next;
}

/** Builds the zip of one export started by `export.start`. Returns what the log line says (never content). */
export async function runExport(deps: Deps, job: ExportJob): Promise<Record<string, unknown>> {
  const start = deps.now();
  const space = await deps.store.getSpace(job.space);
  const x = space ? await deps.store.getItem<StoredExport>(space.id, KIND, job.id) : null;
  if (!space || !x || x.state !== 'running') return { result: 'skipped' };
  if (!lead(space, x.by)) return { result: (await finish(deps, x, { state: 'failed', error: 'forbidden' })).state };
  if (!deps.files?.writer || !deps.files.read) return { result: (await finish(deps, x, { state: 'failed', error: 'export_off' })).state };
  const w = L[x.lang], who = personOf(space), parts = new Set(x.parts);
  const out = deps.files.writer(exportKey(space.id, x.id), ZIP_MIME);
  const zip = new ZipStream(out);
  const lines: string[] = [];
  let threads = 0, files = 0;
  const skipped: string[] = [];
  try {
    if (parts.has('memory')) {
      const entries = await deps.store.listMemory(space.id);
      await zip.text('memory/README.md', memoryMd(entries, w, who), start);
      await zip.text('memory/memory.json', JSON.stringify(entries, null, 2), start);
      lines.push(`- \`memory/\`: ${w.memory}, ${entries.length} ${w.entries}`);
    }
    if (parts.has('skills')) {
      const all = await listSkills(deps, space.id);
      const live = all.filter(s => s.status === 'published');
      for (const s of live) await zip.text(`skills/${safeName(s.name, 64)}/SKILL.md`, skillMd(s), s.at);
      await zip.text('skills/skills.json', JSON.stringify(all, null, 2), start);
      lines.push(`- \`skills/\`: ${live.length} ${w.published} (SKILL.md)`);
    }
    const media: { path: string; key: string; at: number }[] = [], seen = new Set<string>();
    if (parts.has('threads')) {
      // The index rows (listThreads) do not carry every flag on DynamoDB (projection): each thread is read whole, and the
      // memory agent's review conversations, never listed to anyone, stay out.
      const ids = (await deps.store.listThreads(space.id, 0)).sort((a, b) => a.updatedAt - b.updatedAt).map(t => t.id);
      const index: string[] = [];
      for (const tid of ids) {
        const full = await deps.store.getThread(tid);
        if (!full || full.space !== space.id || full.memoryReview || !visibleTo(full, x.by)) continue; // private: its people only
        const t = publicThread(full);
        const msgs = await allMessages(deps, t.id);
        const summary = await deps.store.getSummary(t.id);
        const reactions: Reaction[] = await deps.store.listReactions(t.id);
        const name = threadFile(t, msgs[0]?.at ?? t.updatedAt);
        await zip.text(`conversations/${name}.md`, threadMd(t, msgs, summary, who, w, parts.has('files')), t.updatedAt);
        await zip.text(`conversations/${name}.json`, JSON.stringify({ thread: t, summary, messages: msgs, reactions }, null, 2), t.updatedAt);
        index.push(`| ${day(msgs[0]?.at ?? t.updatedAt)} | ${t.kind === 'topic' ? w.topic : w.thread} | [${t.title.replace(/[|\]\[]/g, ' ')}](${href(`${name}.md`)}) | ${t.state}${t.archived ? ` (${w.archived})` : ''} |`);
        threads++;
        if (parts.has('files')) for (const m of msgs) if (!m.deleted) for (const f of m.files ?? []) if (!seen.has(f.id)) { seen.add(f.id); media.push({ path: mediaPath(f), key: fileKey(space.id, f.id), at: m.at }) }
      }
      await zip.text('conversations/README.md', [`# ${w.threads}`, '', `| ${w.date} | ${w.kind} | ${w.threads} | ${w.status} |`, '|---|---|---|---|', ...index, ''].join('\n'), start);
      lines.push(`- \`conversations/\`: ${threads} ${w.conv} (Markdown, ${w.raw})`);
    }
    // Attachments last: the time and size budgets only ever cut media, never the text.
    for (const m of media) {
      const body = deps.now() - start < MEDIA_BUDGET_MS && zip.written < ZIP_MAX ? await deps.files.read(m.key) : null;
      if (!body) { skipped.push(m.path); continue }
      await zip.stream(m.path, body, m.at);
      files++;
    }
    if (parts.has('files')) lines.push(`- \`media/\`: ${files} ${w.media}${skipped.length ? `, ${skipped.length} ${w.left}` : ''}`);
    await zip.text('README.md', [`# ${w.title} ${space.name ?? space.id} (\`${space.id}\`)`, '', `${w.on} ${when(start)} ${w.by} ${who(x.by)}.`, '',
      `## ${w.parts}`, '', ...lines, '', w.never, '', ...(skipped.length ? [`## ${w.files}: ${w.left}`, '', ...skipped.map(p => `- ${p}`), ''] : [])].join('\n'), start);
    await zip.text('space.json', JSON.stringify({ format: 'briefling-export', version: 1, space: { id: space.id, name: space.name ?? space.id, about: space.about ?? '' },
      exportedAt: start, by: x.by, parts: x.parts }, null, 2), start);
    const size = await zip.end();
    const r = await finish(deps, x, { state: 'ready', size, threads, files, skipped: skipped.length });
    return { result: r.state, space: space.id, size, threads, files, skipped: skipped.length, ms: deps.now() - start };
  } catch (e) {
    console.error('export_failed', space.id, x.id, (e as Error)?.name, (e as Error)?.message?.slice(0, 200));
    await out.abort().catch(() => undefined);
    const cur = await deps.store.getItem<StoredExport>(space.id, KIND, x.id);
    if (cur?.state === 'running') await finish(deps, cur, { state: 'failed', error: 'failed' });
    return { result: 'failed', space: space.id, ms: deps.now() - start };
  }
}

// ---------------------------------------------------------------- frames of the lead

/** The space's exports, the older ones (past EXPORT_KEEP_MS, or beyond EXPORT_LIST_MAX) dropped with their zip. */
async function kept(deps: Deps, space: string): Promise<StoredExport[]> {
  const all = (await deps.store.listItems<StoredExport>(space, KIND)).sort((a, b) => b.at - a.at);
  const now = deps.now(), keep: StoredExport[] = [];
  for (const x of all) {
    if (keep.length < EXPORT_LIST_MAX && now - x.at < EXPORT_KEEP_MS) { keep.push(x); continue }
    await deps.files?.remove(exportKey(space, x.id)).catch(() => undefined);
    await deps.store.deleteItem(space, KIND, x.id);
  }
  return keep;
}
/** A « running » export whose job died (Lambda killed): shown failed, and no longer blocks a new one. */
const shown = (x: StoredExport, now: number): ExportInfo => x.state === 'running' && now - x.at > EXPORT_RUN_MS ? { ...infoOf(x), state: 'failed', error: 'timeout' } : infoOf(x);

async function human(deps: Deps, who: Principal, f: any, reply: Reply, _connId: string) {
  need(str(f.client_id, 64) && id(f.space));
  const space = await memberSpace(deps, who, f.space);
  need(lead(space, who.id), 'forbidden');
  const mine = async () => (await kept(deps, space.id)).filter(x => x.by === who.id).map(x => shown(x, deps.now()));
  const list = async () => { await reply({ v: 2, type: 'export.list', client_id: f.client_id, space: space.id, exports: await mine() }) };
  if (f.type === 'export.list') return list();
  if (f.type === 'export.start') {
    const parts = exportPartsIn(f.parts);
    need(!!parts && (f.lang === undefined || f.lang === 'fr' || f.lang === 'en'));
    need(!!deps.queueExport && !!deps.files?.writer, 'export_off');
    // One export at a time per space: each one reads the whole space.
    const now = deps.now();
    need(!(await kept(deps, space.id)).some(x => x.state === 'running' && now - x.at <= EXPORT_RUN_MS), 'export_busy');
    const x: StoredExport = { id: deps.newId(), space: space.id, by: who.id, at: now, parts: parts!, state: 'running', lang: f.lang ?? 'en', version: 1 };
    need(await deps.store.putItem(space.id, KIND, x, null), 'conflict');
    try { await deps.queueExport!({ space: space.id, id: x.id }) }
    catch (e) { console.error('export_queue_failed', space.id, (e as Error)?.name); await finish(deps, x, { state: 'failed', error: 'failed' }) }
    console.log('export_start', JSON.stringify({ space: space.id, id: x.id, parts }));
    return list();
  }
  if (f.type === 'export.link') {
    need(id(f.id));
    const x = await deps.store.getItem<StoredExport>(space.id, KIND, f.id);
    need(!!x && x.by === who.id && x.state === 'ready' && deps.now() - x.at < EXPORT_KEEP_MS && !!deps.files?.presignFor, 'not_found');
    const name = exportFileName(space.id, x!.at);
    const url = await deps.files!.presignFor!(exportKey(space.id, x!.id), { id: x!.id, name, mime: ZIP_MIME, size: x!.size ?? 0 }, EXPORT_LINK_S);
    await reply({ v: 2, type: 'export.link', client_id: f.client_id, space: space.id, id: x!.id, url, name });
    return;
  }
  need(false, 'unknown_type');
}

export const exporter: HubModule = { prefix: 'export', human };
