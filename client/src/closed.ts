// Closed view, pure part (no DOM, tested in client/test/closed.test.ts): closures merged from the hub's `closed.stats`
// and the loaded threads, cut into local days and Monday weeks, and the list grouped by week then by day.
import type { PublicThread } from '../../protocol/frames.ts';
import { CLOSED_WEEKS, closedTime, isClosed, type ClosedItem } from '../../protocol/closed.ts';

export interface DayStat { n: number; usd: number }
export interface Closure { at: number; usd: number }

/** Local midnight of `at`; days and weeks move by the calendar (DST: a day may last 23 or 25 h). */
export const startOfDay = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const addDays = (at: number, n: number) => { const d = new Date(at); d.setDate(d.getDate() + n); return d.getTime(); };
/** Local Monday 00:00 of the week of `at`. */
export const weekOf = (at: number) => { const d = new Date(startOfDay(at)); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.getTime(); };
/** `YYYY-MM-DD` in local time. */
export const dayKey = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Every closure of the space: the hub's (whole history of the last weeks) overridden by the loaded threads, which are
 *  live (a thread reopened or closed since the hub's answer counts as it is now). */
export function closures(hub: readonly ClosedItem[] | null | undefined, loaded: Iterable<PublicThread>, space: string): Map<string, Closure> {
  const out = new Map<string, Closure>((hub ?? []).map(([id, at, usd]) => [id, { at, usd }]));
  for (const f of loaded) {
    if (f.space !== space || f.memoryReview) continue;
    if (isClosed(f)) out.set(f.id, { at: closedTime(f), usd: f.usage?.usd ?? 0 });
    else out.delete(f.id);
  }
  return out;
}

/** Count and spend per local day. */
export function perDay(c: Iterable<Closure>): Map<string, DayStat> {
  const out = new Map<string, DayStat>();
  for (const x of c) { const k = dayKey(x.at), d = out.get(k) ?? { n: 0, usd: 0 }; d.n++; d.usd += x.usd; out.set(k, d); }
  return out;
}

export interface TimeDay { key: string; at: number; n: number; usd: number; future: boolean }
export interface TimeWeek { start: number; days: TimeDay[]; n: number; usd: number }

/** The timeline: `weeks` Monday weeks up to the current one, most recent first, each with its 7 days. */
export function timeline(now: number, days: Map<string, DayStat>, weeks = CLOSED_WEEKS): TimeWeek[] {
  const cur = weekOf(now), today = startOfDay(now), out: TimeWeek[] = [];
  for (let w = 0; w < weeks; w++) {
    const start = addDays(cur, -7 * w), list: TimeDay[] = [];
    for (let i = 0; i < 7; i++) { const at = addDays(start, i), k = dayKey(at), s = days.get(k); list.push({ key: k, at, n: s?.n ?? 0, usd: s?.usd ?? 0, future: at > today }); }
    out.push({ start, days: list, n: list.reduce((a, d) => a + d.n, 0), usd: list.reduce((a, d) => a + d.usd, 0) });
  }
  return out;
}

/** Shade of a day cell, 0 (none) to 4, relative to the busiest day shown. */
export const level = (n: number, max: number) => n <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(n / Math.max(max, 1) * 4)));

export interface ListDay<T> { key: string; at: number; items: T[] }
export interface ListWeek<T> { start: number; days: ListDay<T>[] }

/** The list grouped by week then by day, both most recent first; `items` already sorted by closing time, newest first. */
export function grouped<T>(items: readonly T[], at: (x: T) => number): ListWeek<T>[] {
  const out: ListWeek<T>[] = [];
  for (const x of items) {
    const t = at(x), w = weekOf(t), k = dayKey(t);
    let wk = out.at(-1);
    if (!wk || wk.start !== w) out.push(wk = { start: w, days: [] });
    let d = wk.days.at(-1);
    if (!d || d.key !== k) wk.days.push(d = { key: k, at: startOfDay(t), items: [] });
    d.items.push(x);
  }
  return out;
}

/** A week of the list is unfolded by default when it is the current one or the one before (the last two). */
export const openByDefault = (week: number, now: number) => week >= addDays(weekOf(now), -7);
