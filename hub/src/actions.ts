// Actions of a space (Settings › Actions, formerly « shared resources »): what an agent takes right before doing it
// (deploying a stack, publishing a release, using the emulator), so two threads never do it at once. `action.acquire`
// grants it (up to N threads at once) or queues the thread; the end of the turn or `action.release` frees it and hands
// it to the next parked thread, which is resumed. Each action lists the agents allowed to take it (empty = all) and may
// need a human go (never a turn woken by another agent's mention). A guest of a thread (an agent called there by a
// mention) may take an action it is allowed, never queued: busy, it is told so. The router keeps the dispatch and the
// turn gates common to every agent frame.
import { ACTION_LOG_MAX, ACTION_MAX_HOLDERS, AGENT_RE, DEFAULT_ACTION, MAX_RESOURCES, RESOURCE_RE, actionOpts, allowedTo, typedResource, validResourceRule,
  type ActionCard, type ActionLock, type ActionOpts, type ActionTake, type HubFrame, type Message, type Principal } from '../../protocol/frames.ts';
import { MAX_SPACE_AGENTS } from './agents.ts';
import { logEvent } from './details.ts';
import { queuedNow } from './queuetalk.ts';
import { passedGo } from '../../protocol/relay.ts';
import { type Deps, type Space, type StoredResource, type StoredThread, Refused, addressed, afterSpaceChange, agentsOf, boardDriven, broadcast, canAdmin, canSee, deliver, id,
  inTurn, mutateThread, need, omit, parallelOf, publicThread, str, turnAuthor, wakes } from './router.ts';

export const publicAction = (r: StoredResource): ActionLock =>
  ({ space: r.space, action: r.resource, holders: r.holders, agents: r.agents, queue: r.queue, since: r.since, version: r.version, ...(r.log?.length ? { log: r.log } : {}) });
const read = (deps: Deps, space: string, action: string) => deps.store.getResource(space, action);
const holdsIt = (r: StoredResource, thread: string, agent?: string) => { const i = r.holders.indexOf(thread); return i >= 0 && (!agent || r.agents[i] === agent); };
/** `r` without the holding of `thread` (by `agent` when given); its open take in the log gets its end. */
const without = (deps: Deps, r: StoredResource, thread: string, agent?: string): StoredResource => {
  const keep = r.holders.map((h, i) => !(h === thread && (!agent || r.agents[i] === agent)));
  const now = deps.now(), log = r.log?.map(x => x.end === undefined && x.thread === thread && (!agent || x.agent === agent) ? { ...x, end: now } : x);
  return { ...r, holders: r.holders.filter((_, i) => keep[i]), agents: r.agents.filter((_, i) => keep[i]), since: now, ...(log ? { log } : {}) };
};
/** The take's line, newest last, the oldest dropped past ACTION_LOG_MAX (written with the record: no index, no extra write). */
const take = (thread: string, agent: string, by: string | null | undefined, go: boolean, at: number, via?: string): ActionTake =>
  ({ thread, agent, ...(by ? { by } : {}), ...(go ? { go: true as const } : {}), ...(via ? { via } : {}), at });
const logged = (r: StoredResource, t: ActionTake) => [...(r.log ?? []), t].slice(-ACTION_LOG_MAX);

/** Read-modify-write of an action, optimistic lock, 3 attempts. Returns the record as written (or as read when `fn` changes nothing). */
export async function mutateAction(deps: Deps, space: string, action: string, fn: (r: StoredResource) => StoredResource | null): Promise<StoredResource> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await read(deps, space, action);
    const base: StoredResource = cur ?? { space, resource: action, holders: [], agents: [], queue: [], since: 0, version: 0, by: {} };
    const n = fn(base);
    if (!n) return base;
    const next = { ...n, version: base.version + 1 };
    if (!(await deps.store.putResource(next, cur ? cur.version : null))) continue;
    await broadcast(deps, space, { v: 2, type: 'event', event: 'action.updated', data: publicAction(next) });
    return next;
  }
  throw new Error('action_conflict');
}

/**
 * Did a human who may make `agent` act here wake its current turn? The last such message addressed to it must be newer
 * than the last time another agent's mention (or poll) woke it (`relay.woke`, hub/src/relay.ts): a mention alone is
 * never a go. No human message for it at all: the agent in charge's turn acts for the opener of a card or a routine's
 * lead. Returns the human who gave the go (null: none). Only a direct go: it is what a mention may pass on.
 */
export async function directGo(deps: Deps, space: Space, thread: StoredThread, agent: string): Promise<string | null> {
  const woke = thread.relay?.woke?.[agent] ?? 0;
  const last = await deps.store.lastMessages(thread.id, 100);
  for (let i = last.length - 1; i >= 0; i--) {
    const m = last[i];
    if (m.author.kind !== 'human' || m.deleted || !wakes(space, m.author.id, thread, m)) continue;
    if (!addressed(space, last.slice(0, i + 1), m, thread).includes(agent)) continue;
    return m.at > woke ? m.author.id : null;
  }
  return agent === thread.owner && !woke ? await turnAuthor(deps, space, thread) : null;
}

/**
 * The human go for `action` in `agent`'s current turn: its own (directGo), else the one passed on by the mention that
 * woke this turn (inherited go, protocol/relay.ts `passedGo`): the mentioning agent had a direct go and named `action`.
 * Only that action, only that woken turn, never in a chain (a passed go is never passed on). `via`: the agent that
 * passed it on.
 */
export async function humanGo(deps: Deps, space: Space, thread: StoredThread, agent: string, action: string): Promise<{ by: string; via?: string } | null> {
  const own = await directGo(deps, space, thread, agent);
  if (own) return { by: own };
  const g = passedGo(thread.relay, agent, action);
  return g && wakes(space, g.by, thread) ? { by: g.by, via: g.from } : null;
}

/**
 * `acquire_action` tool: the agent takes an action right before doing it. Gates: threads only, during the agent's own
 * turn there, in a turn some human the hub trusts here acts for, action declared by the admin (the agent never invents
 * one), agent allowed (`not_allowed`, detail = the allowed agents), human go when the action needs it (`no_go`). Busy:
 * the agent in charge's thread is parked (Waiting, no « Your turn ») and resumed when it is its own; a guest is told it
 * is busy. Cooperative by nature: nothing stops an agent from doing it without acquiring it (assumed).
 */
export async function acquire(deps: Deps, thread: StoredThread, as: string, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  const name = f.action;
  need(str(f.client_id, 64) && typeof name === 'string' && RESOURCE_RE.test(name));
  need(thread.kind !== 'topic', 'not_thread');
  const guest = as !== thread.owner;
  need(guest ? inTurn(thread, as) : thread.facts.turnActive, 'no_turn');
  const space = await deps.store.getSpace(thread.space); need(!!space, 'forbidden');
  need(!boardDriven(space!), 'board_driven');
  need(guest || !(await queuedNow(deps, thread)), 'queued'); // a talk turn while queued: Lounge rights, no action
  const p = parallelOf(space!);
  need(p.resources.includes(name), 'unknown_resource');
  const o = actionOpts(p, name);
  if (!allowedTo(o, as)) throw new Refused('not_allowed', o.agents.join(', '));
  const by = await turnAuthor(deps, space!, thread); need(!!by, 'no_turn');
  const go = o.go ? await humanGo(deps, space!, thread, as, name) : null;
  if (o.go && !go) throw new Refused('no_go');
  const who = go?.by ?? by!, via = go?.via;
  let granted = false, queued = false, holder: string | null = null, position = 0, changed = false;
  await mutateAction(deps, space!.id, name, r => {
    granted = false; queued = false; holder = null; position = 0; changed = false;
    if (holdsIt(r, thread.id, as)) { granted = true; return null; }
    if (!r.holders.includes(thread.id) && r.holders.length < o.max) {
      granted = true; changed = true;
      return { ...r, holders: [...r.holders, thread.id], agents: [...r.agents, as], queue: r.queue.filter(x => x !== thread.id), by: omit(r.by, thread.id), since: deps.now(),
        log: logged(r, take(thread.id, as, who, o.go, deps.now(), via)) };
    }
    holder = r.holders[0] ?? null;
    if (guest) return null; // a guest never parks the thread of the agent in charge
    queued = true;
    const i = r.queue.indexOf(thread.id);
    if (i >= 0) { position = i + 1; return null; }
    changed = true; position = r.queue.length + 1;
    return { ...r, queue: [...r.queue, thread.id], by: { ...r.by, [thread.id]: who } };
  });
  if (changed) await logEvent(deps, thread, granted ? { at: deps.now(), kind: 'resource', resource: name, op: 'acquired', agent: as, by: who, ...(o.go ? { go: true as const } : {}), ...(via ? { via } : {}) }
    : { at: deps.now(), kind: 'resource', resource: name, op: 'queued', agent: as });
  if (queued) {
    const t = await mutateThread(deps, thread.id, { type: 'parked', resource: name });
    await broadcast(deps, t.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(t) });
  }
  const title = holder ? (await deps.store.getThread(holder))?.title ?? 'another thread' : undefined;
  const busy = granted ? {} : { holder: title, ...(queued ? { position } : {}) };
  await reply({ v: 2, type: 'action.result', client_id: f.client_id, action: name, granted, ...(granted ? {} : { queued }), ...busy });
}

/** `release_action` tool: done with it (no effect if this agent does not hold it in this thread). Reply `ack`. */
export async function release(deps: Deps, thread: StoredThread, as: string, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  const name = f.action;
  need(str(f.client_id, 64) && typeof name === 'string' && RESOURCE_RE.test(name));
  const space = await deps.store.getSpace(thread.space); need(!!space, 'forbidden');
  const r = await read(deps, space!.id, name);
  if (r && holdsIt(r, thread.id, as)) {
    await mutateAction(deps, space!.id, name, x => holdsIt(x, thread.id, as) ? without(deps, x, thread.id, as) : null);
    await logEvent(deps, thread, { at: deps.now(), kind: 'resource', resource: name, op: 'released', agent: as });
    await pump(deps, space!, name);
  }
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: thread.id, msg_id: '' });
}

/**
 * The thread frees the actions it holds (`held`; only those of `agent` when given: a turn end frees its own agent's)
 * and/or leaves the queues (`queued`); the freed ones go to the next threads.
 */
export async function freeActions(deps: Deps, space: Space, thread: string, what: { held: boolean; queued: boolean; agent?: string }) {
  const all = (await deps.store.listResources(space.id));
  if (!all.length) return;
  let unpark = false;
  for (const r of all) {
    const holds = what.held && holdsIt(r, thread, what.agent), queued = what.queued && r.queue.includes(thread);
    if (!holds && !queued) continue;
    let freed = false;
    await mutateAction(deps, space.id, r.resource, x => {
      const held = what.held && holdsIt(x, thread, what.agent), q = what.queued && x.queue.includes(thread);
      freed = held;
      if (!held && !q) return null;
      const y = held ? without(deps, x, thread, what.agent) : x;
      return q ? { ...y, queue: y.queue.filter(z => z !== thread), by: omit(y.by, thread) } : y;
    });
    if (freed) await logEvent(deps, { id: thread }, { at: deps.now(), kind: 'resource', resource: r.resource, op: 'released', ...(what.agent ? { agent: what.agent } : {}) });
    if (queued) unpark = true;
  }
  if (unpark) { // out of every queue: no longer Waiting for an action
    const t = await deps.store.getThread(thread);
    if (t?.facts.parked) {
      const next = await mutateThread(deps, thread, { type: 'parked', resource: null });
      await broadcast(deps, next.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
    }
  }
  await pumpAll(deps, space);
}

/** Every action with a free place and a queue goes to its next threads (whose turn has ended). */
async function pumpAll(deps: Deps, space: Space) {
  const p = parallelOf(space);
  for (const r of (await deps.store.listResources(space.id))) if (r.queue.length && r.holders.length < actionOpts(p, r.resource).max) await pump(deps, space, r.resource);
}

/**
 * A free place of an action goes to the first parked thread of its queue: the hub grants it, then resumes the thread
 * with a message attributed to the trusted human who triggered the parked turn (like the handover of the hand). A thread
 * still mid-turn (or already holding it through a guest) keeps the head of the queue: its turn end pumps again. A thread
 * put away, no longer parked on it or whose agent is no longer allowed is dropped.
 */
export async function pump(deps: Deps, space: Space, action: string) {
  const o = actionOpts(parallelOf(space), action);
  for (let i = 0; i < 20; i++) {
    const r = await read(deps, space.id, action);
    if (!r || r.holders.length >= o.max || !r.queue.length) return;
    const [head, ...rest] = r.queue;
    const t = await deps.store.getThread(head);
    const valid = !!t && t.space === space.id && !t.archived && !t.facts.manual && t.facts.parked === action && allowedTo(o, t.owner);
    if (valid && (t!.facts.turnActive || r.holders.includes(head))) return;
    const next: StoredResource = valid ? { ...r, holders: [...r.holders, head], agents: [...r.agents, t!.owner], queue: rest, by: omit(r.by, head), since: deps.now(), version: r.version + 1,
        log: logged(r, take(head, t!.owner, r.by[head], o.go, deps.now())) }
      : { ...r, queue: rest, by: omit(r.by, head), version: r.version + 1 };
    if (!(await deps.store.putResource(next, r.version))) continue;
    await broadcast(deps, space.id, { v: 2, type: 'event', event: 'action.updated', data: publicAction(next) });
    if (!valid) continue;
    await logEvent(deps, t!, { at: deps.now(), kind: 'resource', resource: action, op: 'acquired', agent: t!.owner, ...(r.by[head] ? { by: r.by[head] } : {}), ...(o.go ? { go: true as const } : {}) });
    await resume(deps, space, t!, action, r.by[head]);
  }
}

/** The parked thread now holds `action`: the agent picks up where it stopped. Message not stored (like the kickoff). */
async function resume(deps: Deps, space: Space, thread: StoredThread, action: string, by: string) {
  const t = await mutateThread(deps, thread.id, { type: 'parked', resource: null });
  await broadcast(deps, t.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(t) });
  const last = await deps.store.lastMessages(thread.id, 30);
  const since = last.findLastIndex(m => m.author.kind === 'agent');
  const go: Message = { id: deps.newId(), thread: thread.id, author: { kind: 'human', id: by }, type: 'text', at: deps.now(),
    text: `briefling: the action ${action} you were waiting for is now yours. Resume the paused work and do it now; it is released at the end of this turn (or with release_action).` };
  await deliver(deps, space, t, go, last.slice(since + 1));
}

/**
 * Settings saved: an action removed loses its queue (threads no longer parked), a queued thread whose agent is no
 * longer allowed leaves it, a holder keeps it until its turn ends; more places (N raised) go to the queue now.
 */
export async function settleActions(deps: Deps, space: Space) {
  const p = parallelOf(space);
  for (const r of (await deps.store.listResources(space.id))) {
    if (!r.queue.length) continue;
    const kept = p.resources.includes(r.resource), o = actionOpts(p, r.resource);
    const out: string[] = [];
    for (const id of r.queue) {
      const t = kept ? await deps.store.getThread(id) : null;
      if (!kept || !t || !allowedTo(o, t.owner)) out.push(id);
    }
    if (!out.length) continue;
    await mutateAction(deps, space.id, r.resource, x => x.queue.some(y => out.includes(y)) ? { ...x, queue: x.queue.filter(y => !out.includes(y)), by: Object.fromEntries(Object.entries(x.by).filter(([k]) => !out.includes(k))) } : null);
    for (const id of out) {
      const t = await deps.store.getThread(id);
      if (t?.facts.parked !== r.resource) continue;
      const next = await mutateThread(deps, id, { type: 'parked', resource: null });
      await broadcast(deps, next.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
    }
  }
  await pumpAll(deps, space);
}


// ---------------------------------------------------------------- « Add this action? » card (plan step 3)
// An agent proposes a new action (`propose_action` tool, e.g. the agent whose machine has MLX proposes `gpu:mlx`), so
// the other agents discover it in their context. The hub only posts a card; a space admin approves it (added to
// Settings › Actions exactly like a saved one) or refuses it. The agent never writes the settings itself.

/** The space with `name` added as an action (its rule and options, defaults not stored, as `parallelIn` does). */
function withAction(space: Space, c: ActionCard): Space {
  const p = parallelOf(space), agents = agentsOf(space);
  const o: ActionOpts = { ...c.opts, agents: c.opts.agents.filter(a => agents.includes(a)) }; // an agent removed since is dropped
  const plain = !o.agents.length && o.max === DEFAULT_ACTION.max && o.go === DEFAULT_ACTION.go;
  const actions = { ...(p.actions ?? {}), ...(plain ? {} : { [c.name]: o }) };
  return { ...space, parallel: { ...p, resources: [...p.resources, c.name], rules: { ...(p.rules ?? {}), [c.name]: c.rule },
    ...(Object.keys(actions).length ? { actions } : {}) }, version: (space.version ?? 0) + 1 };
}

/** Agent frame `action.propose`: during a turn a trusted human triggered, the agent in charge (guests are refused before). */
export async function proposeAction(deps: Deps, cur: StoredThread, as: string, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64) && typeof f.name === 'string' && Array.isArray(f.agents) && typeof f.go === 'boolean' && Number.isSafeInteger(f.max)
    && (f.why === undefined || (typeof f.why === 'string' && f.why.length <= 500)));
  need(inTurn(cur, as), 'no_turn');
  const space = await deps.store.getSpace(cur.space); need(!!space, 'forbidden');
  const by = await turnAuthor(deps, space!, cur);
  need(!!by && space!.trusted.includes(by), 'no_turn');
  const name = f.name.trim();
  need(typedResource(name), 'bad_name');
  const rule = validResourceRule(f.rule); need(rule !== null, 'bad_rule');
  need(f.max >= 1 && f.max <= ACTION_MAX_HOLDERS, 'bad_frame');
  const agents = agentsOf(space!);
  need(f.agents.length <= MAX_SPACE_AGENTS && f.agents.every((a: unknown) => typeof a === 'string' && AGENT_RE.test(a) && agents.includes(a)) && new Set(f.agents).size === f.agents.length, 'bad_agent');
  const p = parallelOf(space!);
  need(!p.resources.includes(name), 'exists');
  need(p.resources.length < MAX_RESOURCES, 'too_many');
  const why = typeof f.why === 'string' && f.why.trim() ? f.why.trim() : undefined;
  const newAction: ActionCard = { name, rule: rule!, opts: { agents: [...f.agents], max: f.max, go: f.go }, by: as, ...(why ? { why } : {}), status: 'open' };
  const msg: Message = { id: deps.newId(), thread: cur.id, author: { kind: 'agent', id: as }, type: 'action', text: `Add the action ${name}?`, newAction, at: deps.now() };
  await deps.store.upsertMessage(msg);
  await broadcast(deps, space!.id, { v: 2, type: 'event', event: 'message.created', data: msg });
  console.log('action_proposed', JSON.stringify({ space: space!.id, action: name, agent: as, by }));
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: cur.id, msg_id: msg.id });
}

/**
 * Human frame `action.decide`: a space admin (or global admin) approves the card (the action is written to the space,
 * conditional on its version: of two admins at once, the second finds it `exists`) or refuses it. The card is closed
 * after the space write, so a failed write leaves it open.
 */
export async function decideAction(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64) && id(f.thread) && id(f.msg) && typeof f.ok === 'boolean');
  const thread = await deps.store.getThread(f.thread); need(!!thread, 'forbidden');
  const first = await deps.store.getSpace(thread!.space);
  need(!!first && canSee(first, who.id) && await canAdmin(deps, who.id, first), 'forbidden');
  const card = await deps.store.getMessage(thread!.id, f.msg);
  need(!!card && card.type === 'action' && !!card.newAction, 'not_found');
  need(card!.newAction!.status === 'open', 'closed');
  if (f.ok) {
    let saved: Space | null = null;
    for (let attempt = 0; attempt < 3 && !saved; attempt++) {
      const s = attempt ? await deps.store.getSpace(thread!.space) : first;
      need(!!s, 'forbidden');
      const p = parallelOf(s!);
      need(!p.resources.includes(card!.newAction!.name), 'exists');
      need(p.resources.length < MAX_RESOURCES, 'too_many');
      const next = withAction(s!, card!.newAction!);
      if (await deps.store.updateSpace(next, s!.version ?? 0)) saved = next;
    }
    need(!!saved, 'stale');
    await afterSpaceChange(deps, saved!, await deps.store.listInstances());
  }
  const decided: Message = { ...card!, newAction: { ...card!.newAction!, status: f.ok ? 'approved' : 'refused', decided: { by: who.id, at: deps.now() } }, rev: (card!.rev ?? 0) + 1 };
  const r = await deps.store.upsertMessage(decided);
  need(!!r, 'closed');
  await broadcast(deps, thread!.space, { v: 2, type: 'event', event: 'message.updated', data: r!.message });
  console.log('action_decided', JSON.stringify({ space: thread!.space, action: card!.newAction!.name, ok: f.ok, by: who.id }));
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: thread!.id, msg_id: card!.id });
}
