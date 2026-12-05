// « Force » a queued thread (protocol/force.ts): a lead of the space starts a thread waiting in its agent's queue at
// once, on one place more than the agent's limit. The thread goes from `queue` to `holders` and into `forced`, which
// `promote`/`take` (router.ts) leave out of the count: when it ends (done, Done, Closed, Release) the place goes away
// with it, never to the next queued thread. Then the usual handover: its waiting message, the relaunch after talk
// turns (queuetalk.ts) or the kickoff of a thread opened from a card. Refused while it depends on something else.
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { forceBlock } from '../../protocol/force.ts';
import { type Deps, type Next, boardDriven, handOver, id, memberSpace, mutateLock, need, omit, str } from './router.ts';
import type { HubModule } from './modules.ts';

async function human(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(f.type === 'force.start', 'unknown_type');
  need(str(f.client_id, 64) && id(f.thread));
  const t = await deps.store.getThread(f.thread);
  need(!!t && t.kind !== 'topic' && !t.archived && !t.facts.manual, 'not_found');
  const space = await memberSpace(deps, who, t!.space);
  need(space.trusted.includes(who.id), 'forbidden'); // makes the agent work beyond its limit: a lead's call
  const card = t!.plan ? await deps.store.getMessage(t!.plan.parent, t!.plan.card) : null;
  const plan = card?.type === 'plan' ? card.plan : undefined;
  const parkedIn = (await deps.store.listResources(space.id)).some(r => r.queue.includes(t!.id));
  const lock = await deps.store.getLock(space.id, t!.owner);
  const facts = {
    queued: !!lock?.queue?.includes(t!.id), after: !!t!.after?.length,
    planOpen: t!.plan ? !!plan && plan.status === 'running' && plan.current === t!.plan.step : null,
    board: boardDriven(space), parked: !!t!.facts.parked || parkedIn,
  };
  const block = forceBlock(facts);
  if (block) need(false, block);
  let next: Next | null = null;
  await mutateLock(deps, space.id, t!.owner, l => {
    next = null;
    if (!l.queue.includes(t!.id)) return null; // left the queue meanwhile (its turn came, Closed)
    const talk = l.talk?.[t!.id];
    next = { thread: t!.id, by: l.by[t!.id] ?? who.id, ...(talk ? { talk } : {}) };
    return { ...l, queue: l.queue.filter(x => x !== t!.id), holders: [...l.holders, t!.id], forced: [...(l.forced ?? []), t!.id],
      by: omit(l.by, t!.id), talk: omit(l.talk ?? {}, t!.id), delivered: { ...l.delivered, [t!.id]: 0 }, since: deps.now() };
  });
  need(!!next, 'not_queued');
  console.log('force_start', JSON.stringify({ space: space.id, thread: t!.id, agent: t!.owner, by: who.id }));
  await reply({ v: 2, type: 'force.started', client_id: f.client_id, thread: t!.id });
  await handOver(deps, space, t!.owner, next!);
}

export const force: HubModule = { prefix: 'force', human };
