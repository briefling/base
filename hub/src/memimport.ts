// « Import from repo » of the Memory view (docs/project-status.md « Project memory »): an admin brings a repo's memory
// files (unstrikeable format, protocol/memory.ts memoryFileIn) into the space's memory once. product decision: trusted
// content, published at once with gate `manual` (the admin's click is the human act), traced in `imported`.
// Idempotent: the entry id derives from the repo and the path, written only if absent, so a second click adds only the
// new files and never overwrites (nor restores) an entry already imported. All or nothing on the 300 live entries.
// The same click reads the repo's skills (`skills/…/SKILL.md`, protocol/skills.ts skillFileIn): each one is proposed,
// never published, a human approves it in the Skills tab (importSkills below). Answered in `skills` of the reply.
import { createHash } from 'node:crypto';
import { MEMORY_IMPORT_FILES_MAX, MEMORY_IMPORT_RE, MEMORY_LIVE_MAX, memoryFileIn, type MemoryEntry, type MemoryFileError } from '../../protocol/memory.ts';
import { SKILL_IMPORT_FILES_MAX, SKILL_IMPORT_RE, SKILL_LIVE_MAX, publishedSkill, skillFileIn, type SkillFileError, type SpaceSkill } from '../../protocol/skills.ts';
import type { HubFrame } from '../../protocol/frames.ts';
import { SKILL_KIND, listSkills } from './skills.ts';
import { broadcast, canAdmin, type Deps, type GithubJob } from './router.ts';
import { NOT_INSTALLED, type Forge } from './forge.ts';
import { gitCode, gitForge, gitRepos, type GitForge } from './gitlabsource.ts';

/** `forge` (the GitHub App) is absent on a standalone server: a GitLab project of the space needs none. */
type JobDeps = Deps & { forge?: Forge };
type Job = Extract<GithubJob, { kind: 'memimport' }>;
const READS_AT_ONCE = 8;

/** Stable id of the entry imported from `path` of `repo` (the repo's case ignored, as GitHub and GitLab do). */
export const importId = (repo: string, path: string) => `imp-${createHash('sha256').update(`${repo.toLowerCase()}:${path}`).digest('hex').slice(0, 40)}`;

const ghCode = (m: string) => gitCode(m, NOT_INSTALLED);
type SkillsResult = NonNullable<Extract<HubFrame, { type: 'memory.imported' }>['skills']>;

/**
 * The skills part of an import: every `skills/…/SKILL.md` of the commit proposed as a skill (pending, `imported`), a
 * new version of a published name `replaces` it. Idempotent: the id derives from the repo, the path and the blob, so an
 * unchanged file is skipped and a changed one is proposed again; a file whose text is already published or waiting
 * under its name is skipped too. All or nothing on SKILL_LIVE_MAX (an admin's click: SKILL_PENDING_MAX is for agents).
 */
async function importSkills(deps: JobDeps, space: string, by: string, repo: string, sha: string, blobs: Map<string, string>, forge: GitForge): Promise<SkillsResult> {
  const paths = [...blobs.keys()].filter(p => SKILL_IMPORT_RE.test(p)).sort();
  const none = { added: 0, existing: 0, failed: [] as { path: string; why: SkillFileError }[] };
  if (!paths.length) return none;
  if (paths.length > SKILL_IMPORT_FILES_MAX) return { ...none, error: 'too_many' };
  const all = await listSkills(deps, space);
  const known = new Set(all.map(s => s.id));
  const idOf = (p: string) => importId(repo, `${p}@${blobs.get(p)}`);
  const fresh = paths.filter(p => !known.has(idOf(p)));
  let existing = paths.length - fresh.length;
  const failed: { path: string; why: SkillFileError }[] = [], ok: { path: string; name: string; description: string; text: string }[] = [];
  try {
    for (let i = 0; i < fresh.length; i += READS_AT_ONCE) {
      const part = fresh.slice(i, i + READS_AT_ONCE);
      const texts = await Promise.all(part.map(p => forge.blobText(repo, blobs.get(p)!)));
      part.forEach((path, k) => { const r = skillFileIn(path, texts[k]); if ('error' in r) failed.push({ path, why: r.error }); else ok.push({ path, ...r }); });
    }
  } catch (e) {
    console.error('skillimport_blob_failed', space, repo, (e as Error)?.message?.slice(0, 200));
    return { ...none, error: ghCode((e as Error)?.message ?? '') };
  }
  const live = all.filter(s => s.status === 'published' || s.status === 'pending');
  const wanted = ok.filter(f => !live.some(s => s.name === f.name && s.text === f.text));
  existing += ok.length - wanted.length;
  if (live.length + wanted.length > SKILL_LIVE_MAX) return { added: 0, existing, failed, error: 'skills_full', live: live.length, wanted: wanted.length };
  const now = deps.now();
  let added = 0;
  for (const f of wanted) {
    const old = publishedSkill(all, f.name);
    const skill: SpaceSkill = { id: idOf(f.path), space, name: f.name, description: f.description, text: f.text, sources: [`${repo}:${f.path}`],
      author: by, thread: '', by, at: now, status: 'pending', ...(old ? { replaces: old.id } : {}), imported: { by, at: now, repo, sha }, version: 1 };
    if (await deps.store.putItem(space, SKILL_KIND, skill, null)) { added++; await broadcast(deps, space, { v: 2, type: 'event', event: 'skill.updated', data: skill }); }
    else existing++; // a concurrent click wrote it in between
  }
  return { added, existing, failed };
}

export async function memoryImport(deps: JobDeps, job: Job): Promise<{ result: string; added?: number; existing?: number; failed?: number; skills?: number }> {
  const answer = (x: Partial<Extract<HubFrame, { type: 'memory.imported' }>>) => deps.sender.send(job.conn,
    { v: 2, type: 'memory.imported', client_id: job.client_id, space: job.space, repo: job.repo, added: 0, existing: 0, failed: [], ...x });
  // The rights again: the frame was checked by the WebSocket Lambda, but they may have changed since it was queued.
  const space = await deps.store.getSpace(job.space);
  const repo = space && (await gitRepos(deps, space)).find(r => r.toLowerCase() === job.repo.toLowerCase());
  if (!space || !space.members.includes(job.by) || !(await canAdmin(deps, job.by, space)) || !repo) { await answer({ error: 'forbidden' }); return { result: 'forbidden' }; }
  let sha: string, paths: string[], blobs: Map<string, string>, forge: GitForge;
  try {
    forge = await gitForge(deps, space, repo);
    sha = await forge.branchHead(repo, await forge.defaultBranch(repo));
    blobs = (await forge.commitTree(repo, sha)).blobs;
    paths = [...blobs.keys()].filter(p => MEMORY_IMPORT_RE.test(p)).sort();
  } catch (e) {
    const code = ghCode((e as Error)?.message ?? '');
    console.error('memimport_read_failed', job.space, repo, (e as Error)?.message?.slice(0, 200));
    await answer({ error: code }); return { result: code };
  }
  // Skills first: their answer rides every reply below, whatever happens to the memory notes.
  const skills = await importSkills(deps, space.id, job.by, repo, sha, blobs, forge);
  if (skills.added || skills.failed.length || skills.error) console.log('skillimport', space.id, `${repo}@${sha.slice(0, 7)}`, JSON.stringify({ ...skills, failed: skills.failed.map(x => `${x.why} ${x.path}`) }));
  if (paths.length > MEMORY_IMPORT_FILES_MAX) { await answer({ sha, skills, error: 'too_many' }); return { result: 'too_many' }; }
  const entries = await deps.store.listMemory(space.id);
  const known = new Set(entries.map(e => e.id));
  const fresh = paths.filter(p => !known.has(importId(repo, p)));
  const existing = paths.length - fresh.length;
  // Read only the new files, a few at a time (GitHub's secondary rate limits).
  const parsed: { path: string; r: ReturnType<typeof memoryFileIn> }[] = [];
  try {
    for (let i = 0; i < fresh.length; i += READS_AT_ONCE) {
      const part = fresh.slice(i, i + READS_AT_ONCE);
      const texts = await Promise.all(part.map(p => forge.blobText(repo, blobs.get(p)!)));
      part.forEach((path, k) => parsed.push({ path, r: memoryFileIn(repo, path, texts[k]) }));
    }
  } catch (e) {
    const code = ghCode((e as Error)?.message ?? '');
    console.error('memimport_blob_failed', job.space, repo, (e as Error)?.message?.slice(0, 200));
    await answer({ sha, skills, error: code }); return { result: code };
  }
  const failed: { path: string; why: MemoryFileError }[] = [];
  const ok: { path: string; f: Exclude<ReturnType<typeof memoryFileIn>, { error: MemoryFileError }> }[] = [];
  for (const { path, r } of parsed) { if ('error' in r) failed.push({ path, why: r.error }); else ok.push({ path, f: r }); }
  // All or nothing: half a memory imported is worse than a clear refusal (archive entries or compact, then retry).
  const live = entries.filter(e => e.status === 'published' || e.status === 'pending').length;
  if (live + ok.length > MEMORY_LIVE_MAX) {
    await answer({ sha, skills, existing, failed, error: 'memory_full', live, wanted: ok.length });
    return { result: 'memory_full', existing, failed: failed.length };
  }
  const now = deps.now();
  let added = 0, raced = 0;
  for (const { path, f } of ok) {
    const e: MemoryEntry = { id: importId(repo, path), space: space.id, text: f.text, kind: 'rule', sources: f.sources, author: f.author,
      thread: '', by: job.by, at: f.at ?? now, status: 'published', gate: 'manual', imported: { by: job.by, at: now, repo, sha }, version: 1 };
    if (await deps.store.putMemory(e, null)) { added++; await broadcast(deps, space.id, { v: 2, type: 'event', event: 'memory.updated', data: e }); }
    else raced++; // written by a concurrent click in between: already there
  }
  console.log('memimport', space.id, `${repo}@${sha.slice(0, 7)}`, JSON.stringify({ added, existing: existing + raced, failed: failed.map(x => `${x.why} ${x.path}`) }));
  await answer({ sha, skills, added, existing: existing + raced, failed });
  return { result: 'imported', added, existing: existing + raced, failed: failed.length, skills: skills.added };
}
