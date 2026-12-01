// « Bienvenue » topic of the tutorial (protocol/welcome.ts): opened by the hub in the space's Lounge for one person,
// owned by the space's default agent, flagged `welcome` on the thread. Opened from hub/src/firststeps.ts (first
// launch, relaunch); the router only calls `welcomeTalks` (who a message is for), `welcomeMessage` (the wrap) and
// `welcomeAfter` (the first name read).
import { visibleAgents } from '../../protocol/memory.ts';
import { generalId, topicText, type HubFrame, type Message, type Principal } from '../../protocol/frames.ts';
import { currentStep, firstNameOf, taskExamples, welcomeIntro, welcomeLineText, welcomePrompt, welcomeTitle, type AgentFacts, type WelcomeLang, type WelcomeLine, type WelcomeStep } from '../../protocol/welcome.ts';
import { featuresOf } from '../../protocol/agentcaps.ts';
import { setFirstName } from './members.ts';
import { agentsOf, ownersOf } from './agentowners.ts';
import { broadcast, cap, kickoff, memberSpace, modOn, mutateThread, need, publicThread, take, wakes, type Deps, type Instance, type Space, type StoredThread } from './router.ts';
import { markFirstStep } from './firststeps.ts';
import type { HubModule } from './modules.ts';

/** Creates the topic `id` for `person` in `space` (its id was claimed in their checklist first). */
export async function openWelcomeTopic(deps: Deps, space: Space, id: string, person: string, lang: WelcomeLang): Promise<void> {
  const agent = space.defaultAgent;
  if (!agent) return; // a space without an agent: no welcome topic (its checklist still works)
  const served = (await deps.store.listInstances()).some(i => i.agents.includes(agent));
  const title = welcomeTitle(lang);
  const topic = await mutateThread(deps, null, { type: 'noop' },
    { id, space: space.id, title, owner: agent, kind: 'topic', author: agent, authorAgent: true, text: topicText(title) },
    undefined, t => ({ ...t, welcome: { by: person, lang }, people: [person] }));
  const first: Message = { id: deps.newId(), thread: id, author: { kind: 'system', id: 'briefling' }, type: 'text',
    text: welcomeIntro(lang, { agent: cap(agent), served }), at: deps.now() };
  await deps.store.upsertMessage(first);
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(topic) });
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: first });
  console.log('welcome_topic', JSON.stringify({ space: space.id, thread: id, by: person, agent, served }));
}

/** In a welcome topic, a message with no mention is for its agent (like an applet's « Discuss » topic). */
export const welcomeTalks = (space: Space, t: StoredThread): boolean => !!t.welcome && visibleAgents(space).includes(t.owner);

/** The person's first message in their welcome topic, not read yet: the answer to its one question, their first name. */
export const isNameCue = (t: StoredThread, msg: Message): boolean =>
  !!t.welcome && !t.welcome.named && msg.author.kind === 'human' && msg.author.id === t.welcome.by && msg.type === 'text';

/**
 * After the person's first message in their welcome topic: the first name read in it is kept on the topic (once,
 * claimed there) and becomes their display name when they had none of their own. The agent answers it itself.
 */
export async function welcomeAfter(deps: Deps, space: Space, t: StoredThread, msg: Message): Promise<void> {
  if (!isNameCue(t, msg)) return;
  const name = firstNameOf(msg.text);
  let claimed = false;
  const next = await mutateThread(deps, t.id, { type: 'noop' }, undefined, undefined, x => {
    claimed = false;
    if (!x.welcome || x.welcome.named) return x;
    claimed = true;
    return { ...x, welcome: { ...x.welcome, named: { msg: msg.id, ...(name ? { name } : {}) } } };
  });
  if (!claimed) return;
  if (name) await setFirstName(deps, t.welcome!.by, name).catch(e => console.error('welcome_name_failed', (e as Error)?.name));
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
  await postPlanAndCard(deps, space, next, name ?? (space.names?.[t.welcome!.by] ?? '')).catch(e => console.error('welcome_card_failed', (e as Error)?.name));
  await postArrival(deps, space, next, name ?? (space.names?.[t.welcome!.by] ?? '')).catch(e => console.error('welcome_arrival_failed', (e as Error)?.name));
  console.log('welcome_named', JSON.stringify({ space: space.id, thread: t.id, by: t.welcome!.by, named: !!name }));
}

/** What the hub knows of an agent from the instance that serves it (never what the agent says of itself). */
export function factsOf(space: Space, agent: string, instances: readonly Instance[]): AgentFacts {
  const inst = instances.find(i => i.agents.includes(agent));
  const owner = ownersOf(space)[agent];
  return { engine: !inst ? null : inst.plugin?.kind === 'acp' ? 'acp' : 'hermes', ...(inst?.plugin?.version ? { version: inst.plugin.version } : {}),
    caps: featuresOf(inst?.plugin?.tools), ...(owner ? { owner } : {}) };
}

/**
 * Right after the first name: the checked plan « Welcome <name>: your agent in briefling » (« first name » ticked, « here
 * is <agent> » in progress) and the agent's identity card (what the hub knows; the client adds the agent's own card,
 * « declared by the agent »), then one line per other agent of the space. Posted once, by briefling, in id order.
 */
async function postPlanAndCard(deps: Deps, space: Space, t: StoredThread, name: string): Promise<void> {
  const lang = t.welcome!.lang, agent = t.owner, instances = await deps.store.listInstances();
  const agents = agentsOf(space);
  const others = agents.filter(a => a !== agent).map(a => {
    const role = space.agentRoles?.[a];
    return { id: a, ...(role ? { role } : {}), engine: factsOf(space, a, instances).engine };
  });
  const lines: WelcomeLine[] = [
    { kind: 'plan', name, agent, done: ['name'] },
    { kind: 'agent', name, agent, facts: factsOf(space, agent, instances), others },
  ];
  const ids = lines.map(() => deps.newId()).sort(); // same millisecond = random order: the plan first
  for (const [i, l] of lines.entries()) {
    const m: Message = { id: ids[i], thread: t.id, author: { kind: 'system', id: 'briefling' }, type: 'text',
      text: welcomeLineText(lang, l, cap(agent)), at: deps.now(), welcome: l };
    await deps.store.upsertMessage(m);
    await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: m });
  }
  // The plan line's id, kept on the topic: the next steps tick it in place.
  await mutateThread(deps, t.id, { type: 'noop' }, undefined, undefined, x => x.welcome ? { ...x, welcome: { ...x.welcome, done: x.welcome.done ?? ['name'], plan: ids[0] } } : x);
}

/** Ticks (or skips) `step` on the topic and rewrites the plan line in place; false = already there (a replay). */
async function markStep(deps: Deps, t: StoredThread, step: WelcomeStep, how: 'done' | 'skipped', extra: { accessAt?: number } = {}): Promise<boolean> {
  let changed = false;
  const next = await mutateThread(deps, t.id, { type: 'noop' }, undefined, undefined, x => {
    changed = false;
    const w = x.welcome;
    if (!w || (w.done ?? []).includes(step) || (w.skipped ?? []).includes(step)) return x;
    changed = true;
    const done = how === 'done' ? [...(w.done ?? ['name']), step] : w.done ?? ['name'];
    const skipped = how === 'skipped' ? [...(w.skipped ?? []), step] : w.skipped;
    return { ...x, welcome: { ...w, done, ...(skipped ? { skipped } : {}), ...extra } };
  });
  if (!changed) return false;
  await broadcast(deps, next.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
  const w = next.welcome!, plan = w.plan ? await deps.store.getMessage(next.id, w.plan) : null;
  if (plan?.welcome?.kind === 'plan') {
    const line: WelcomeLine = { ...plan.welcome, done: w.done, ...(w.skipped ? { skipped: w.skipped } : {}) };
    const r = await deps.store.upsertMessage({ ...plan, welcome: line });
    if (r) await broadcast(deps, next.space, { v: 2, type: 'event', event: 'message.updated', data: r.message });
  }
  console.log('welcome_step', JSON.stringify({ space: next.space, thread: next.id, step, how }));
  return true;
}

/**
 * The guide's turn ended in the welcome topic (router, turn.ended). Its first turn after the first name presented it:
 * « here is <agent> » is ticked and « open the access » begins (the person's next message carries its rules). A later
 * turn of that step ending with no card open closes it: ticked when it posted at least one green-light card, skipped
 * when it posted none (it said it cannot). A turn that leaves a card open waits for the answer.
 */
export async function welcomeTurnEnded(deps: Deps, t: StoredThread, agent: string): Promise<void> {
  const w = t.welcome;
  if (!w?.named || agent !== t.owner) return;
  const step = currentStep(w.done ?? ['name'], w.skipped);
  if (step === 'agent') { await markStep(deps, t, 'agent', 'done', { accessAt: deps.now() }); return; }
  if (step !== 'access' || t.facts.pendingAsk) return;
  const since = w.accessAt ?? 0;
  const msgs = await deps.store.lastMessages(t.id, 100);
  if (!msgs.some(m => m.author.kind === 'human' && m.author.id === w.by && m.at >= since)) return; // never got the rules
  const cards = msgs.filter(m => m.type === 'ask' && m.ask?.items && m.author.kind === 'agent' && m.author.id === agent && m.at >= since);
  if (await markStep(deps, t, 'access', cards.length ? 'done' : 'skipped')) await postTaskCard(deps, t).catch(e => console.error('welcome_task_failed', (e as Error)?.name));
}

/** A system line of the welcome topic (Message.welcome), posted by briefling and broadcast; its id. */
async function postLine(deps: Deps, t: StoredThread, l: WelcomeLine): Promise<string> {
  const m: Message = { id: deps.newId(), thread: t.id, author: { kind: 'system', id: 'briefling' }, type: 'text',
    text: welcomeLineText(t.welcome!.lang, l, cap(l.agent)), at: deps.now(), welcome: l };
  await deps.store.upsertMessage(m);
  await broadcast(deps, t.space, { v: 2, type: 'event', event: 'message.created', data: m });
  return m.id;
}

/** The « open the access » step closed: the « What shall we start with? » card (three examples + « something else »), once. */
async function postTaskCard(deps: Deps, t: StoredThread): Promise<void> {
  const cur = await deps.store.getThread(t.id);
  const w = cur?.welcome;
  if (!w || w.taskCard) return;
  const id = await postLine(deps, cur!, { kind: 'task', name: w.named?.name ?? '', agent: cur!.owner, examples: taskExamples(w.lang) });
  await mutateThread(deps, t.id, { type: 'noop' }, undefined, undefined, x => x.welcome && !x.welcome.taskCard ? { ...x, welcome: { ...x.welcome, taskCard: id } } : x);
}

/**
 * Bonus of the plan's step 4: « newcomer: <first name> + <agent> » in the Bar for the space's leads (notified), once,
 * when the person named themselves. Nobody else to tell (the person is the only lead, standalone's Home) = nothing.
 */
async function postArrival(deps: Deps, space: Space, t: StoredThread, name: string): Promise<void> {
  const person = t.welcome!.by, to = space.trusted.filter(p => p !== person && space.members.includes(p));
  if (!to.length || !modOn(space, 'general')) return;
  const l: WelcomeLine = { kind: 'arrival', name, agent: t.owner, person, topic: t.id };
  const gid = generalId(space.id), at = deps.now();
  const m: Message = { id: deps.newId(), thread: gid, author: { kind: 'system', id: 'briefling' }, type: 'text', text: welcomeLineText(t.welcome!.lang, l, cap(t.owner)), at, welcome: l };
  const general = await mutateThread(deps, (await deps.store.getThread(gid)) ? gid : null, { type: 'noop' },
    { id: gid, space: space.id, title: 'General', owner: space.defaultAgent ?? '', kind: 'topic' }, undefined, x => ({ ...x, general: true, last: { author: 'briefling', text: m.text, at } }));
  await deps.store.upsertMessage(m);
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: m, notify: to });
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(general) });
  if (deps.queuePush) await deps.queuePush({ thread: gid, version: general.version, to, by: person, msg: m.id }).catch(e => console.error('push_queue_failed', (e as Error)?.name));
}

/**
 * `welcome.task`: the person picks an example (or types « something else ») on the card. It opens a NORMAL thread owned
 * by their guide, whose first message is theirs: no wrap, no demo rule, the space's usual rules (a green light for any
 * real action), delivered like any request. Claimed once on the topic; the card then links to the thread.
 */
async function pickTask(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(typeof f.client_id === 'string' && f.client_id.length <= 64 && typeof f.thread === 'string' && typeof f.msg === 'string'
    && ((Number.isInteger(f.pick) && f.pick >= 0 && f.pick < 3 && f.text === undefined) || (f.pick === undefined && typeof f.text === 'string' && !!f.text.trim() && f.text.length <= 4000)));
  const topic = await deps.store.getThread(f.thread);
  need(!!topic?.welcome, 'not_found');
  const space = await memberSpace(deps, who, topic!.space);
  const w = topic!.welcome!;
  need(w.by === who.id && w.taskCard === f.msg, 'forbidden');
  need(!w.task, 'stale');
  need(wakes(space, who.id, { kind: 'thread' }), 'not_trusted'); // opening a thread makes the agent work
  need(modOn(space, 'threads'), 'module_off');
  const text = f.text !== undefined ? f.text.trim() : taskExamples(w.lang)[f.pick];
  const threadId = deps.newId();
  let claimed = false;
  const t2 = await mutateThread(deps, topic!.id, { type: 'noop' }, undefined, undefined, x => {
    claimed = false;
    if (!x.welcome || x.welcome.task) return x;
    claimed = true;
    return { ...x, welcome: { ...x.welcome, task: { thread: threadId } }, spawned: [...(x.spawned ?? []), threadId] };
  });
  need(claimed, 'stale');
  const title = (text.split('\n').find((x: string) => x.trim()) ?? text).replace(/\s+/g, ' ').trim().slice(0, 80); // its first line
  const thread = await mutateThread(deps, null, { type: 'human.post', trusted: true }, { id: threadId, space: space.id, title, owner: topic!.owner, from: topic!.id, opener: who.id },
    undefined, x => ({ ...x, people: [who.id] }));
  const first: Message = { id: deps.newId(), thread: threadId, author: { kind: 'human', id: who.id }, type: 'text', text, at: deps.now() };
  await deps.store.upsertMessage(first);
  const card = await deps.store.getMessage(topic!.id, f.msg);
  if (card?.welcome?.kind === 'task') {
    const r = await deps.store.upsertMessage({ ...card, welcome: { ...card.welcome, opened: { thread: threadId, title } } });
    if (r) await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.updated', data: r.message });
  }
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(thread) });
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(t2) });
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: first });
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: threadId, msg_id: first.id });
  console.log('welcome_task', JSON.stringify({ space: space.id, topic: topic!.id, thread: threadId, pick: f.pick ?? 'other' }));
  await markFirstStep(deps, space.id, 'plan');
  if (!(await take(deps, space, thread, first.at, who.id))) return; // the agent is on another thread: started when its turn comes
  await kickoff(deps, space, thread, who.id, [first]);
}

/** The task thread opened from the card ended `done`: « a first real task » is ticked on the plan. Posts nothing in the thread. */
export async function welcomeTaskDone(deps: Deps, thread: StoredThread): Promise<void> {
  if (!thread.from) return;
  const topic = await deps.store.getThread(thread.from);
  if (topic?.welcome?.task?.thread === thread.id) await markStep(deps, topic, 'task', 'done');
}

export const welcomeModule: HubModule = { prefix: 'welcome', human: async (deps, who, f, reply) => {
  need(f.type === 'welcome.task', 'unknown_type');
  await pickTask(deps, who, f, reply);
} };

/** The message as its agent gets it: the newcomer's message in their welcome topic, wrapped in the guide's rules; else null. */
export function welcomeMessage(t: StoredThread, msg: Message, agent: string, who: string): Message | null {
  if (!t.welcome || agent !== t.owner || msg.author.kind !== 'human' || msg.author.id !== t.welcome.by || (msg.type !== 'text' && msg.type !== 'answer')) return null;
  const first = msg.type === 'text' && (isNameCue(t, msg) || t.welcome.named?.msg === msg.id);
  const name = t.welcome.named?.name ?? (first ? firstNameOf(msg.text) : null) ?? who;
  const step = t.welcome.named ? currentStep(t.welcome.done ?? ['name'], t.welcome.skipped) : null;
  return { ...msg, text: welcomePrompt(name, t.welcome.lang, msg.text, first, { step }) };
}
