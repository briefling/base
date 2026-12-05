// Dependencies between threads (`propose_thread` `after`): a thread opened from a card that names
// threads, or cards not yet opened, of the same space waits, never started and holding no place of its agent, until
// each finishes `done`; then it starts like a card just opened. A dependency closed without `done` (Closed, Later,
// archived, a card dismissed or replaced) leaves it waiting on Your turn: a lead launches it anyway or closes it.
// Links back (hub only): `blocks` on the awaited thread, `cardWaiters` on the conversation holding an awaited card; each
// change of those (outcome done, Done, Closed, archive, card opened or dropped) re-checks the waiting threads.
import { AFTER_MAX, afterKey, type AfterDep, type AfterRef, type Principal } from '../../protocol/frames.ts';
import { visibleAgents } from '../../protocol/memory.ts';
import { flowsTo } from './access.ts';
import { type Deps, type Space, type StoredThread, boardDriven, broadcast, id, kickoff, memberSpace, modOn, mutateThread, need, publicThread, take } from './router.ts';

/** Waiting threads remembered per awaited thread (a thread waited on by more is rare; the oldest links drop first). */
export const BLOCKS_MAX = 30;

/**
 * `after` of a `thread.propose` frame, checked against the space: undefined when absent or empty, else the card's
 * dependencies with their titles. Refused `bad_frame` when malformed, `bad_after` when one is not a thread (or an open
 * thread card) of this space whose content may show in `src` (hub/src/access.ts), or is named twice.
 */
export async function afterRefs(deps: Deps, src: StoredThread, raw: unknown): Promise<AfterRef[] | undefined> {
  if (raw === undefined) return undefined;
  need(Array.isArray(raw) && raw.length <= AFTER_MAX);
  const out: AfterRef[] = [];
  for (const r of raw as any[]) {
    need(!!r && typeof r === 'object' && id(r.id) && (r.card === undefined || typeof r.card === 'boolean') && (r.doubt === undefined || typeof r.doubt === 'boolean'));
    const x = await deps.store.getThread(r.id);
    need(!!x && x.space === src.space && !x.memoryReview && !x.titleFor && !x.general && flowsTo(x, src), 'bad_after');
    let ref: AfterRef;
    if (r.card) {
      // The conversation's open « Make it a thread? » card (one open card per conversation), never the one this new card replaces.
      const m = x!.facts.pendingCard && x!.id !== src.id ? await deps.store.getMessage(x!.id, x!.facts.pendingCard) : null;
      need(m?.type === 'propose' && m.propose?.status === 'open' && !m.propose.space && !m.propose.topic, 'bad_after');
      ref = { id: x!.id, card: m!.id, title: m!.propose!.title };
    } else {
      need(x!.kind !== 'topic', 'bad_after'); // a topic never finishes `done`
      ref = { id: x!.id, title: x!.title };
    }
    if (r.doubt) ref.doubt = true;
    need(!out.some(o => afterKey(o) === afterKey(ref)), 'bad_after');
    out.push(ref);
  }
  return out.length ? out : undefined;
}

/** A dependency's state now; a card opened since is followed to its thread. */
async function live(deps: Deps, d: Pick<AfterDep, 'id' | 'card' | 'title'>): Promise<AfterDep> {
  let { id: at, card } = d;
  if (card) {
    const m = await deps.store.getMessage(at, card);
    const p = m?.type === 'propose' ? m.propose : undefined;
    if (!p || p.status === 'dismissed' || p.status === 'superseded') return { id: at, card, title: d.title, state: 'dropped' };
    if (p.status === 'open' || !p.thread) return { id: at, card, title: d.title, state: 'wait' };
    at = p.thread; card = undefined;
  }
  const x = await deps.store.getThread(at);
  const state = !x ? 'dropped' : x.facts.outcome?.kind === 'done' ? 'done' : x.archived || x.facts.manual ? 'dropped' : 'wait';
  return { id: at, title: x?.title ?? d.title, state };
}

/** `waiter` is told when `d` changes: on the awaited thread (`blocks`) or on the conversation of the awaited card. */
async function link(deps: Deps, d: AfterDep, waiter: string) {
  if (d.card) await mutateThread(deps, d.id, { type: 'noop' }, undefined, undefined, x => x.cardWaiters?.some(w => w.card === d.card && w.thread === waiter) ? x
    : { ...x, cardWaiters: [...(x.cardWaiters ?? []), { card: d.card!, thread: waiter }].slice(-BLOCKS_MAX) }, false);
  else await mutateThread(deps, d.id, { type: 'noop' }, undefined, undefined, x => x.blocks?.includes(waiter) ? x
    : { ...x, blocks: [...(x.blocks ?? []), waiter].slice(-BLOCKS_MAX) }, false);
}

/** Linked, then read again: a card opened (or a thread finished) between the read and the link is never missed. */
async function follow(deps: Deps, d: AfterDep, waiter: string): Promise<AfterDep> {
  let s = await live(deps, d);
  for (let i = 0; i < 3 && s.state === 'wait'; i++) {
    await link(deps, s, waiter);
    const again = await live(deps, s);
    if (again.id === s.id && again.card === s.card) return again;
    s = again;
  }
  return s;
}

/**
 * A thread just opened from a card with dependencies (`refs`), the human keeping `kept` (afterKey; undefined = all):
 * true when it waits (the caller neither takes a place nor kicks it off), false when nothing is left to wait for.
 */
export async function afterOpen(deps: Deps, thread: StoredThread, refs: AfterRef[] | undefined, kept: string[] | undefined): Promise<boolean> {
  const keep = (refs ?? []).filter(r => kept === undefined || kept.includes(afterKey(r)));
  if (!keep.length) return false;
  // The fact is written by the check (with the broadcast), not here: it changes there.
  await mutateThread(deps, thread.id, { type: 'noop' }, undefined, undefined,
    x => ({ ...x, after: keep.map(r => ({ id: r.id, title: r.title, ...(r.card ? { card: r.card } : {}), state: 'wait' as const })) }));
  await afterCheck(deps, thread.id);
  return true;
}

/** The space still lets this thread start on its own: opener trusted, agent in the space, threads on, no board. */
const startable = (space: Space, t: StoredThread) => !!t.opener && space.trusted.includes(t.opener) && visibleAgents(space).includes(t.owner)
  && modOn(space, 'threads') && !boardDriven(space);

/**
 * Re-checks a waiting thread: each dependency's state is written back; all `done` (and the space still lets it start)
 * starts it, a dropped one (or a gate gone) puts it on Your turn. Nothing for a thread not waiting, Closed or archived
 * (its states are still written, so a reopen shows them right).
 */
export async function afterCheck(deps: Deps, threadId: string) {
  const t = await deps.store.getThread(threadId);
  if (!t?.after?.length) return;
  const space = await deps.store.getSpace(t.space);
  if (!space) return;
  const now: AfterDep[] = [];
  for (const d of t.after) now.push(await follow(deps, d, t.id));
  const done = now.every(d => d.state === 'done');
  if (done && startable(space, t) && !t.archived && !t.facts.manual) return await launch(deps, space, t, t.opener!);
  const want = done || now.some(d => d.state === 'dropped') ? 'ask' : 'wait';
  if (t.facts.after === want && JSON.stringify(t.after) === JSON.stringify(now)) return;
  const next = await mutateThread(deps, t.id, x => x.after?.length ? { type: 'after', after: want } : { type: 'noop' }, undefined, undefined,
    x => x.after?.length ? { ...x, after: now } : x, t.facts.after !== want);
  await broadcast(deps, next.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
}

/** Starts a waiting thread (once: a concurrent check finds it started), as if its card had just been opened by `by`. */
async function launch(deps: Deps, space: Space, t: StoredThread, by: string) {
  let won = false;
  const next = await mutateThread(deps, t.id, x => x.after?.length ? { type: 'after', after: null } : { type: 'noop' }, undefined, undefined, x => {
    won = !!x.after?.length;
    if (!won) return x;
    const { after: _, ...rest } = x;
    return rest;
  });
  if (!won) return;
  await broadcast(deps, next.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
  const last = await deps.store.lastMessages(next.id, 30);
  if (!last.length || !(await take(deps, space, next, last[0].at, by))) return; // the agent is busy: started when its turn comes
  await kickoff(deps, space, next, by, last);
}

/** `x` changed (outcome done, Done, Closed, Later, reopened, archived): the threads waiting on it re-check. Never fails the caller. */
export async function afterNotify(deps: Deps, x: Pick<StoredThread, 'id' | 'blocks'>) {
  for (const w of x.blocks ?? []) await afterCheck(deps, w).catch(e => console.error('after_check_failed', JSON.stringify({ thread: w, from: x.id, err: (e as Error)?.name })));
}

/**
 * The card `card` of conversation `conv` left `open`: opened as thread `opened` (its waiters move to that thread), or
 * dismissed / replaced (they re-check and show it dropped). Never fails the caller.
 */
export async function afterCardLeft(deps: Deps, conv: string, card: string, opened?: string) {
  try {
    const c = await deps.store.getThread(conv);
    const waiters = (c?.cardWaiters ?? []).filter(w => w.card === card).map(w => w.thread);
    if (!waiters.length) return;
    await mutateThread(deps, conv, { type: 'noop' }, undefined, undefined, x => ({ ...x, cardWaiters: (x.cardWaiters ?? []).filter(w => w.card !== card) }), false);
    if (opened) await mutateThread(deps, opened, { type: 'noop' }, undefined, undefined,
      x => ({ ...x, blocks: [...new Set([...(x.blocks ?? []), ...waiters])].slice(-BLOCKS_MAX) }), false);
    for (const w of waiters) await afterCheck(deps, w).catch(e => console.error('after_check_failed', JSON.stringify({ thread: w, card, err: (e as Error)?.name })));
  } catch (e) { console.error('after_card_failed', JSON.stringify({ conv, card, err: (e as Error)?.name })); }
}

/** « Launch anyway »: a trusted human starts a thread still waiting on its dependencies. */
export async function afterGo(deps: Deps, who: Principal, f: any) {
  need(id(f.thread));
  const t = await deps.store.getThread(f.thread); need(!!t, 'forbidden');
  const space = await memberSpace(deps, who, t!.space);
  need(space.trusted.includes(who.id), 'forbidden'); // makes the agent work
  need(!!t!.after?.length && !t!.archived && !t!.facts.manual, 'stale');
  need(visibleAgents(space).includes(t!.owner) && modOn(space, 'threads') && !boardDriven(space), 'stale');
  await launch(deps, space, t!, who.id);
}
