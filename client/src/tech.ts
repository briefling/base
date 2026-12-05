// Technical details folded for a member the admin flagged « not technical » (SpaceInfo.nontech): diffs and code
// blocks, commits, CI, tool phrases and deploy rows sit behind a « Details » toggle, never removed; everyone else
// keeps today's display. DOM-free so node can test it (client/test/tech.test.ts).
import type { Key } from './i18n.ts';

/** Timeline rows about code, CI, locks and refused tool calls (details.ts keys): folded for a non-technical reader. */
const TECH_ROWS = new Set<Key>(['det_push', 'det_push_branch', 'det_ci', 'det_merge', 'det_res_acquired', 'det_res_took', 'det_res_took_for', 'det_res_took_go', 'det_res_took_via', 'det_res_queued', 'det_res_released', 'det_refused']);
export const techRow = (key: Key) => TECH_ROWS.has(key);

export type Run<T> = { tech: false; row: T } | { tech: true; rows: T[] };
/** Rows in order, each run of consecutive technical rows grouped into one (folded under one toggle). */
export function foldRuns<T>(rows: readonly T[], isTech: (r: T) => boolean): Run<T>[] {
  const out: Run<T>[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (!isTech(r)) out.push({ tech: false, row: r });
    else if (last?.tech) last.rows.push(r);
    else out.push({ tech: true, rows: [r] });
  }
  return out;
}

/** Activity feed of a non-technical reader: the tool phrases, or the current one alone when the agent sends no feed
 *  (the line itself then no longer shows it). */
export const feedOf = (recent: readonly string[] | undefined, what: string | null | undefined): string[] =>
  recent?.length ? [...recent] : what ? [what] : [];

export type FeedRow = { text: string; at?: number };
/** Rows of the unfolded activity feed, each with its start time (status.recentAt) when the agent sends one per entry of
 *  `recent`; none at all otherwise (older agent, mismatched lengths, or the plain reader's lone current phrase). */
export function feedRows(recent: readonly string[] | undefined, recentAt: readonly number[] | undefined,
  what: string | null | undefined, plain: boolean): FeedRow[] {
  const list = plain ? feedOf(recent, what) : [...(recent ?? [])];
  const at = recent?.length && recentAt?.length === recent.length ? recentAt : null;
  return list.map((text, i) => at ? { text, at: at[i] } : { text });
}
/** « 09:05 »: hours and minutes in the reader's local time, 24 h, whatever the language. */
export function feedClock(ms: number): string {
  const d = new Date(ms), two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
