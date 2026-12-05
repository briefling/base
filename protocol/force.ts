// « Force » a queued thread (hub/src/force.ts, client/src/forceview.ts): a lead starts a thread waiting in its
// agent's queue right away, on one place more than the agent's limit (`AgentLock.forced`), given back at its end and
// never handed to another queued thread. Refused while the thread depends on something else: the pure rule below is
// shared by the hub (refusal code) and the client (greyed button, tooltip).

/** Why a thread cannot be forced: not in its agent's queue, waits for other threads (`after`), a plan step not opened,
 *  a board-driven space (the board's order, `blocked_by`), parked behind an action. */
export type ForceBlock = 'not_queued' | 'after' | 'plan' | 'board' | 'parked';

export interface ForceFacts {
  queued: boolean;           // in its agent's queue (`AgentLock.queue`)
  after: boolean;            // `Thread.after` still waiting (propose_thread `after`)
  planOpen: boolean | null;  // null: not a plan step; false: its step is not the plan's current one
  board: boolean;            // the space is board-driven
  parked: boolean;           // waits for an action (`facts.parked`, or in an action's queue)
}

/** First reason the thread cannot be forced, or null. The dependencies come before « not queued »: a thread waiting
 *  on another one is not in the queue at all, the lead must read what it waits for. */
export function forceBlock(f: ForceFacts): ForceBlock | null {
  if (f.after) return 'after';
  if (f.planOpen === false) return 'plan';
  if (f.board) return 'board';
  if (f.parked) return 'parked';
  if (!f.queued) return 'not_queued';
  return null;
}

/** Holders counted against the agent's limit: a forced thread's place is one more. */
export const countedHolders = (l: { holders: readonly string[]; forced?: readonly string[] }) =>
  l.holders.filter(h => !l.forced?.includes(h)).length;
