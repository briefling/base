// Memory view (project memory of a space): DOM-free logic, tested in client/test/memory.test.ts.
// The hub checks every decision again (membership, reviewer, trust, version): here, only what to show.
import { fold, searchTerms, matchesAll } from '../../protocol/search.ts';
import { skillNeedsTrust, type SpaceSkill } from '../../protocol/skills.ts';
import { lineDiff } from './about.ts';
import { MEMORY_PINS_CHARS, MEMORY_REVIEW_RUNNING_MS, MEMORY_TAGS_MAX, pinCheck, pinnedChars, tagOf, untitled, type MemoryRun, type MemoryAction, type MemoryEntry, type MemoryMode, type MemoryStatus, type MemoryVocab, type MemoryWake } from '../../protocol/memory.ts';

export type MemoryTab = MemoryStatus;
/**
 * Sections of the view, like Radar's types: the project memory itself (facts), the rules (pinned
 * ones joined whole to every turn, the others listed by title), the skills (next step: an index read on demand).
 */
export type MemorySection = 'facts' | 'rules' | 'skills' | 'tags';
export const MEMORY_SECTIONS: MemorySection[] = ['facts', 'rules', 'skills', 'tags'];
/** The entries of a section (skills are not memory entries: skillsShown; the tags pane lists the vocabulary). */
export const ofSection = (entries: MemoryEntry[], sec: MemorySection): MemoryEntry[] =>
  sec === 'skills' || sec === 'tags' ? [] : entries.filter(e => e.kind === (sec === 'rules' ? 'rule' : 'fact'));
/** Per section: what agents read (published) and what waits for a human decision (the dot); tags: the tags, the waiting merges. */
export function sectionCounts(entries: MemoryEntry[], skills: SpaceSkill[] = [], vocab?: MemoryVocab): Record<MemorySection, { n: number; pending: number }> {
  const c = (l: { status: MemoryStatus }[]) => ({ n: l.filter(e => e.status === 'published').length, pending: l.filter(e => e.status === 'pending').length });
  return { facts: c(ofSection(entries, 'facts')), rules: c(ofSection(entries, 'rules')), skills: c(skills),
    tags: { n: tagGroups(entries, vocab).length, pending: vocab?.merges.length ?? 0 } };
}
/**
 * Tags pane (the aliases out of a 60-line fold): one group per tag of the published entries or
 * target of an alias, with its published entry count and its aliases, most used first. A typed word (accents folded)
 * keeps the groups whose tag or one alias matches; inside a group, only the matching aliases unless the tag matches.
 */
export function tagGroups(entries: MemoryEntry[], v: MemoryVocab | undefined, q = ''): { tag: string; n: number; aliases: string[] }[] {
  const n = new Map<string, number>(), al = new Map<string, string[]>();
  for (const e of entries) if (e.status === 'published') for (const tg of e.tags ?? []) n.set(tg, (n.get(tg) ?? 0) + 1);
  for (const [a, tg] of Object.entries(v?.aliases ?? {})) al.set(tg, [...(al.get(tg) ?? []), a]);
  const terms = searchTerms(q);
  const hit = (s: string) => matchesAll(fold(s), terms);
  return [...new Set([...n.keys(), ...al.keys()])]
    .map(tag => { const aliases = (al.get(tag) ?? []).sort(); return { tag, n: n.get(tag) ?? 0, aliases: !terms.length || hit(tag) ? aliases : aliases.filter(hit) }; })
    .filter(g => !terms.length || hit(g.tag) || g.aliases.length)
    .sort((a, b) => b.n - a.n || (a.tag < b.tag ? -1 : 1));
}
/** Opening the view: the facts, unless only rules (then skills, then tag merges) wait for a review. */
export const defaultSection = (entries: MemoryEntry[], skills: SpaceSkill[] = [], vocab?: MemoryVocab): MemorySection => {
  const c = sectionCounts(entries, skills, vocab);
  return c.facts.pending ? 'facts' : c.rules.pending ? 'rules' : c.skills.pending ? 'skills' : c.tags.pending ? 'tags' : 'facts';
};
/** What the hub sent for a space's skills (`skills` frame), kept up to date by `skill.updated`. */
export interface SkillsState { skills: SpaceSkill[]; review: boolean; trusted: boolean }
/** Skills of a tab, most recent first, with every typed word (name, description, text, sources, tags; accents folded). */
export function skillsShown(skills: SpaceSkill[], tab: MemoryTab, q: string): SpaceSkill[] {
  const terms = searchTerms(q);
  return skills.filter(s => s.status === tab && (!terms.length || matchesAll(fold(`${s.name}\n${s.description}\n${s.text}\n${s.sources.join('\n')}\n${(s.tags ?? []).join(' ')}`), terms)))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
}
/** The published version a waiting (or rejected) one would replace once approved: `replaces`, else the one of its name. */
export const skillReplaced = (skills: SpaceSkill[], s: SpaceSkill): SpaceSkill | undefined =>
  s.status === 'published' ? undefined : skills.find(x => x.id === s.replaces && x.status === 'published') ?? skills.find(x => x.status === 'published' && x.name === s.name && x.id !== s.id);
/**
 * Buttons of a skill (the hub checks again, hub/src/skills.ts): reviewers approve or reject a proposal, a trusted human
 * archives, restores, and approves one that replaces a published version (skillNeedsTrust).
 */
export function skillActionsOf(skills: SpaceSkill[], s: SpaceSkill, review: boolean, trusted: boolean): MemoryAction[] {
  const update = !!skillReplaced(skills, s);
  const may = (a: MemoryAction) => skillNeedsTrust(a, { replaces: update ? 'x' : undefined }) ? trusted : review;
  const acts: MemoryAction[] = s.status === 'pending' ? ['approve', 'reject'] : s.status === 'published' ? ['archive'] : s.status === 'archived' ? ['restore'] : ['approve'];
  return acts.filter(may);
}
/** Live update: a skill version replaces the one with the same id only if its version is higher. */
export function upsertSkill(skills: SpaceSkill[], s: SpaceSkill): SpaceSkill[] {
  const i = skills.findIndex(x => x.id === s.id);
  if (i < 0) return [s, ...skills];
  return skills[i].version >= s.version ? skills : skills.map((x, k) => k === i ? s : x);
}
/** An update's changes against the published text: lines added and removed (the diff itself: about.ts lineDiff). */
export const skillChanges = (before: string, after: string) => {
  const d = lineDiff(before, after);
  return { lines: d, added: d.filter(x => x.op === '+').length, removed: d.filter(x => x.op === '-').length };
};
/** Pinned rules' budget for the Rules section: characters used of MEMORY_PINS_CHARS, number pinned. */
export const pinUsage = (entries: MemoryEntry[]) =>
  ({ used: pinnedChars(entries), max: MEMORY_PINS_CHARS, n: entries.filter(e => e.status === 'published' && e.kind === 'rule' && e.pinned).length });
/** The pin button of an entry for a lead: pin (enabled or `full`), unpin, or none (not a published rule, not a lead). */
export function pinAction(entries: MemoryEntry[], e: MemoryEntry, trusted: boolean): { pin: boolean; full: boolean } | null {
  if (!trusted || e.status !== 'published' || e.kind !== 'rule') return null;
  if (e.pinned) return { pin: false, full: false };
  return { pin: true, full: pinCheck(entries, e, true) === 'pins_full' };
}
export const MEMORY_TABS: MemoryTab[] = ['pending', 'published', 'archived', 'rejected'];
/** What the hub sent for a space (`memory` frame), kept up to date by `memory.updated`. */
export interface MemoryState { mode: MemoryMode; entries: MemoryEntry[]; review: boolean; trusted: boolean; agent: string; vocab?: MemoryVocab }

export function counts(entries: MemoryEntry[]): Record<MemoryTab, number> {
  const c: Record<MemoryTab, number> = { pending: 0, published: 0, archived: 0, rejected: 0 };
  for (const e of entries) c[e.status]++;
  return c;
}
/** Opening the view: what waits for a review first, else what agents read. */
export const defaultTab = (entries: MemoryEntry[]): MemoryTab => entries.some(e => e.status === 'pending') ? 'pending' : 'published';

/**
 * Entries of a tab, most recent first, with the picked tag (none: all) and every typed word (text, sources and tags,
 * accents folded).
 */
export function shown(entries: MemoryEntry[], tab: MemoryTab, q: string, tag = ''): MemoryEntry[] {
  const terms = searchTerms(q);
  return entries.filter(e => e.status === tab && (!tag || !!e.tags?.includes(tag))
    && (!terms.length || matchesAll(fold(`${e.title ?? ''}\n${e.text}\n${e.sources.join('\n')}\n${(e.tags ?? []).join(' ')}`), terms)))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at - a.at || (a.id < b.id ? 1 : -1)); // pinned rules first
}
/**
 * Tag filter bar of a tab: its entries' tags with their count there (what clicking shows), most used first, then by
 * name. The picked tag stays listed (count 0) when this tab has none, so it can be cleared.
 */
export function tabTags(entries: MemoryEntry[], tab: MemoryTab, picked = ''): { tag: string; n: number }[] {
  const n = new Map<string, number>();
  for (const e of entries) if (e.status === tab) for (const t of e.tags ?? []) n.set(t, (n.get(t) ?? 0) + 1);
  if (picked && !n.has(picked)) n.set(picked, 0);
  return [...n].map(([tag, k]) => ({ tag, n: k })).sort((a, b) => b.n - a.n || (a.tag < b.tag ? -1 : 1));
}
/** Tags used by fewer entries than this are folded under « N rare tags » in the tag column. */
export const MEM_TAG_RARE = 3;
/**
 * Left column of the view (a list of tags on the phone): « All » with the tab's count, the tags used at least
 * `MEM_TAG_RARE` times in the tab, then the rare ones (folded). The picked tag is always listed, even rare or unused.
 */
export function tagColumn(entries: MemoryEntry[], tab: MemoryTab, picked = ''): { all: number; main: { tag: string; n: number }[]; rare: { tag: string; n: number }[] } {
  const tags = tabTags(entries, tab, picked);
  const listed = (x: { tag: string; n: number }) => x.n >= MEM_TAG_RARE || x.tag === picked;
  return { all: entries.filter(e => e.status === tab).length, main: tags.filter(listed), rare: tags.filter(x => !listed(x)) };
}
/** The tag that marks a decision: inside another picked tag, decisions come first. */
export const DECISION_TAG = 'decision';
/**
 * The list of a picked tag in sections: its decisions first, then the rest, each keeping its order. One unnamed
 * section when nothing to split: no tag picked (All), the picked tag is `decision` itself, or no decision in it.
 */
export function sections(list: MemoryEntry[], tag: string): { key: 'decisions' | 'rest' | null; entries: MemoryEntry[] }[] {
  const isDec = (e: MemoryEntry) => !!e.tags?.includes(DECISION_TAG);
  if (!tag || tag === DECISION_TAG || !list.some(isDec)) return [{ key: null, entries: list }];
  const rest = list.filter(e => !isDec(e));
  return [{ key: 'decisions', entries: list.filter(isDec) }, ...(rest.length ? [{ key: 'rest' as const, entries: rest }] : [])];
}
/** Tags typed by a trusted human (comma or space separated), each normalized as the hub stores it, duplicates dropped. */
export function parseTags(s: string): { tags: string[] } | { error: 'bad'; bad: string } | { error: 'too_many' } {
  const tags: string[] = [];
  for (const raw of s.split(/[\s,]+/).filter(Boolean)) {
    const t = tagOf(raw);
    if (!t) return { error: 'bad', bad: raw };
    if (!tags.includes(t)) tags.push(t);
  }
  return tags.length > MEMORY_TAGS_MAX ? { error: 'too_many' } : { tags };
}
/** Published entries without any tag, or rules without a title: « Tag entries » is useless without them. */
export const untaggedCount = (entries: MemoryEntry[]) => entries.filter(e => e.status === 'published' && (!e.tags?.length || untitled(e))).length;

/** Buttons of an entry for this person (`review`: may approve/reject; `trusted`: may archive/restore). */
export function actionsOf(e: MemoryEntry, review: boolean, trusted: boolean): MemoryAction[] {
  if (e.status === 'pending' && (e.supersedes || e.replaces)) return trusted ? ['approve', 'reject'] : review ? ['reject'] : []; // approving archives: trusted
  if (e.status === 'pending') return review ? ['approve', 'reject'] : [];
  if (e.status === 'published') return trusted ? ['archive'] : [];
  if (e.status === 'archived') return trusted && !e.drop ? ['restore'] : []; // an approved drop: restore the removed entry itself
  if (e.status === 'rejected') return review ? ['approve'] : []; // a human overrides a rejection (the memory agent's included)
  return [];
}

/** Entries waiting for the memory agent (agent mode): « review now » is useless without them. */
export const queued = (entries: MemoryEntry[]) => entries.filter(e => e.status === 'pending' && e.gate === 'queued').length;

/**
 * « Compact »: why it cannot run now, null when it can (the hub checks again): no published entry. A waiting synthesis
 * no longer blocks it: a pass takes one subject, and the hub skips the subjects with a synthesis waiting ('pending'
 * only when every subject has one).
 */
export function compactBlock(entries: MemoryEntry[]): 'nothing' | null {
  return entries.some(e => e.status === 'published') ? null : 'nothing';
}
/** The i18n key of the answer to « Review now » / « Compact » / « Tag entries »; '' = woken (the run banner says it). */
export function wokenKey(what: 'review' | 'compact' | 'tag', result: MemoryWake): string {
  if (result === 'woken') return '';
  if (result === 'unreached') return 'mem_woken_unreached';
  if (what === 'tag') return result === 'nothing' ? 'mem_tag_nothing' : 'mem_woken_running';
  if (what === 'review') return result === 'nothing' ? 'mem_woken_nothing' : 'mem_woken_running';
  return result === 'nothing' ? 'mem_compact_nothing' : result === 'pending' ? 'mem_compact_pending' : 'mem_woken_running';
}

/**
 * The Memory view's banner for the memory agent's turn: running (animated, until its end or MEMORY_REVIEW_RUNNING_MS
 * after the wake, then the hub considers it dead), or its result (closable): `key` = i18n key (plural base when `n`
 * counts), `pending` = a « To review » button.
 */
export type RunBanner = { busy: true; key: 'mem_run_review' | 'mem_run_compact' | 'mem_run_tag' }
  | { busy: false; key: 'mem_run_syntheses' | 'mem_run_waiting'; n: number; pending: true }
  | { busy: false; key: 'mem_run_applied'; n: number; pending: false }
  | { busy: false; key: 'mem_run_compact_none' | 'mem_run_review_done' | 'mem_run_tag_done'; pending: false };
export function runBanner(run: MemoryRun | undefined, now: number): RunBanner | null {
  if (!run) return null;
  if (!run.ended) return now - run.since < MEMORY_REVIEW_RUNNING_MS ? { busy: true, key: `mem_run_${run.what}` } : null;
  const n = run.n ?? 0;
  if (run.what === 'tag') return { busy: false, key: 'mem_run_tag_done', pending: false };
  if (run.what === 'compact') return n ? { busy: false, key: 'mem_run_syntheses', n, pending: true }
    : run.applied ? { busy: false, key: 'mem_run_applied', n: run.applied, pending: false } : { busy: false, key: 'mem_run_compact_none', pending: false };
  return n ? { busy: false, key: 'mem_run_waiting', n, pending: true } : { busy: false, key: 'mem_run_review_done', pending: false };
}
/** Keeps the newest run per space: a late start never hides an end, a new wake replaces an old result. */
export const newerRun = (cur: MemoryRun | undefined, next: MemoryRun): MemoryRun =>
  !cur || next.since > cur.since || (next.since === cur.since && !!next.ended) ? next : cur;
/** The entries a synthesis or a replacement replaces, as the page knows them (missing ones skipped). */
export const replacedBy = (entries: MemoryEntry[], e: MemoryEntry) =>
  (e.supersedes ?? e.replaces ?? []).map(id => entries.find(x => x.id === id)).filter((x): x is MemoryEntry => !!x);

/** « Import from repo » answer (`memory.imported`) as what the view says: done (counts), full (limit), or an error code. */
export type ImportNotice = { kind: 'done'; repo: string; sha: string; added: number; existing: number; failed: number }
  | { kind: 'full'; live: number; wanted: number } | { kind: 'error'; code: string };
/** The skills part of the same answer: proposed (counts), full (limit), an error code, or none (no SKILL.md read). */
export type SkillsImportNotice = { kind: 'done'; added: number; existing: number; failed: number } | { kind: 'full'; live: number; wanted: number } | { kind: 'error'; code: string } | null;
export function skillsImportNotice(x: { added: number; existing: number; failed: unknown[]; error?: string; live?: number; wanted?: number } | undefined): SkillsImportNotice {
  if (!x) return null;
  if (x.error === 'skills_full') return { kind: 'full', live: x.live ?? 0, wanted: x.wanted ?? 0 };
  if (x.error) return { kind: 'error', code: x.error };
  return x.added || x.existing || x.failed.length ? { kind: 'done', added: x.added, existing: x.existing, failed: x.failed.length } : null;
}
export function importNotice(f: { repo: string; sha?: string; added: number; existing: number; failed: unknown[]; error?: string; live?: number; wanted?: number }): ImportNotice {
  if (f.error === 'memory_full') return { kind: 'full', live: f.live ?? 0, wanted: f.wanted ?? 0 };
  if (f.error) return { kind: 'error', code: f.error };
  return { kind: 'done', repo: f.repo, sha: (f.sha ?? '').slice(0, 7), added: f.added, existing: f.existing, failed: f.failed.length };
}

/**
 * Waiting tag merges of the Tags section, with the number of entries each would retag (any status but rejected, as the
 * hub rewrites them), sorted by name (the approved aliases: tagGroups).
 */
export function vocabRows(entries: MemoryEntry[], v: MemoryVocab | undefined): { from: string; to: string; n: number }[] {
  if (!v) return [];
  const uses = (tag: string) => entries.filter(e => e.status !== 'rejected' && e.tags?.includes(tag)).length;
  return v.merges.map(m => ({ from: m.from, to: m.to, n: uses(m.from) })).sort((a, b) => (a.from < b.from ? -1 : 1));
}
/** Live update of the vocabulary: only a higher version replaces the one shown. */
export const newerVocab = (cur: MemoryVocab | undefined, v: MemoryVocab) => !cur || v.version > cur.version ? v : cur;

/** Live update: an entry replaces the one with the same id only if its version is higher. */
export function upsertEntry(entries: MemoryEntry[], e: MemoryEntry): MemoryEntry[] {
  const i = entries.findIndex(x => x.id === e.id);
  if (i < 0) return [e, ...entries];
  if (entries[i].version >= e.version) return entries;
  return entries.map((x, k) => k === i ? e : x);
}
