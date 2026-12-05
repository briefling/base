// Closed shelf of a space: which conversations it holds and when each was closed. Shared by the hub (`closed.stats`,
// the per-day count and spend of the last weeks) and the client (client/src/shelves.ts, client/src/closedview.ts).
import type { PublicThread } from './frames.ts';

export type ClosedFields = Pick<PublicThread, 'kind' | 'state' | 'updatedAt' | 'archived' | 'outcome' | 'closedAt'>;

/** Finished: closed by a human (state done) or a Quiet thread whose agent announced "done" at the end of its turn.
 *  A trusted message clears that outcome (hub `human.post`), so the thread comes back to the list on its own. */
export const finished = (f: Pick<ClosedFields, 'state' | 'outcome'>) => f.state === 'done' || (f.state === 'calm' && f.outcome?.kind === 'done');

/** On the Closed shelf: finished or archived; a live topic stays in the Lounge whatever its state. */
export const isClosed = (f: Pick<ClosedFields, 'kind' | 'state' | 'archived' | 'outcome'>) => !!f.archived || (f.kind !== 'topic' && finished(f));

/** When it was closed: the archive date, the date a human closed it (`closedAt`, hub since Dec 2026), the agent's
 *  « done », else its last activity (a thread closed by a human before `closedAt` existed). Never `updatedAt` first:
 *  a message after the closure moves it. */
export function closedTime(f: Pick<ClosedFields, 'state' | 'updatedAt' | 'archived' | 'outcome' | 'closedAt'>): number {
  if (f.archived) return f.archived.at;
  if (f.state === 'done' && f.closedAt) return f.closedAt;
  return f.outcome?.kind === 'done' ? f.outcome.at : f.updatedAt;
}

/** Weeks the timeline of Closed covers (current week included) and the most closures one `closed.stats` lists. */
export const CLOSED_WEEKS = 12, CLOSED_STATS_MAX = 3000;
/** One closure of `closed.stats`: conversation id, closing time (ms), its LLM spend (USD, 0 when unknown). */
export type ClosedItem = [id: string, at: number, usd: number];
