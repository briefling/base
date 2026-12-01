// « Premiers pas » (protocol/firststeps.ts): each person's checklist of a space, ticked by the hub when the event
// happens (a member invited, an agent joined, a message in the Lounge, a plan launched), never by a frame of the
// client. Stored as `SPACE#<s>` / `FSTEP#<person>`; created for the person who first opens Home (server.ts) or creates a
// space, and by `firststeps.restart` (the menu's « Relaunch the tutorial »). A module without on/off, plugged in through
// hub/src/modules.ts; the router, members.ts, agents.ts and plans.ts only call `markFirstStep` (one line each).
// Frames: `firststeps.get` → `firststeps.state` (steps null = no checklist in this space), `firststeps.restart` → the
// fresh `firststeps.state`; each tick pushes `firststeps.updated` to that person's tabs only.
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { agentsOf } from './agentowners.ts';
import { SPACE_WIDE, type FirstStep, type FirstSteps } from '../../protocol/firststeps.ts';
import { isWelcomeLang, type WelcomeLang } from '../../protocol/welcome.ts';
import { memberSpace, need, sendOne, str, type Deps, type Space } from './router.ts';
import type { HubModule } from './modules.ts';
import { openWelcomeTopic } from './welcome.ts';

const KIND = 'FSTEP';
interface StoredSteps extends FirstSteps { id: string; version: number }

const pub = (s: StoredSteps | null): FirstSteps | null => s ? { at: s.at, done: s.done, ...(s.welcome ? { welcome: s.welcome } : {}) } : null;

/**
 * The checklist's « Bienvenue » topic (hub/src/welcome.ts), opened once per checklist at the person's first read of it
 * (the first launch: the client says its language) and again after each relaunch (a fresh checklist has none). The
 * topic id is claimed in the checklist first (conditional put), so two tabs open one topic.
 */
async function withWelcome(deps: Deps, space: Space, cur: StoredSteps, lang: WelcomeLang): Promise<StoredSteps> {
  for (let i = 0, c: StoredSteps | null = cur; i < 3 && c; i++) {
    if (c.welcome) return c;
    const next: StoredSteps = { ...c, version: c.version + 1, welcome: deps.newId() };
    if (await deps.store.putItem(space.id, KIND, next, c.version)) {
      try { await openWelcomeTopic(deps, space, next.welcome!, next.id, lang) }
      catch (e) { console.error('welcome_failed', space.id, (e as Error)?.name) }
      return next;
    }
    c = await deps.store.getItem<StoredSteps>(space.id, KIND, c.id);
  }
  return cur;
}

/** What is already true in the space when a checklist starts: another member, an agent that an instance serves. The
 *  Lounge and the plan are only ticked by what happens from then on. */
async function factsOf(deps: Deps, space: Space, now: number): Promise<FirstSteps['done']> {
  const done: FirstSteps['done'] = {};
  if (space.members.length > 1) done.invite = now;
  if (space.github || space.gitlab) done.board = now; // a board already attached (GitHub Project or GitLab)
  const agents = agentsOf(space);
  if ((await deps.store.listInstances()).some(i => i.agents.some(a => agents.includes(a)))) done.agent = now;
  return done;
}

/** Starts (or restarts, `reset`) the person's checklist in the space. Without `reset`, an existing one is kept. */
export async function startFirstSteps(deps: Deps, spaceId: string, person: string, reset = false): Promise<FirstSteps | null> {
  for (let i = 0; i < 3; i++) {
    const space = await deps.store.getSpace(spaceId);
    if (!space || space.archived || !space.members.includes(person)) return null;
    const cur = await deps.store.getItem<StoredSteps>(spaceId, KIND, person);
    if (cur && !reset) return pub(cur);
    const now = deps.now();
    const next: StoredSteps = { id: person, version: (cur?.version ?? 0) + 1, at: now, done: await factsOf(deps, space, now) };
    if (await deps.store.putItem(spaceId, KIND, next, cur ? cur.version : null)) return pub(next);
  }
  return null;
}

async function pushTo(deps: Deps, space: string, person: string, steps: FirstSteps) {
  const ev: HubFrame = { v: 2, type: 'event', event: 'firststeps.updated', data: { space, steps } };
  for (const sub of await deps.store.listSubs(space)) {
    if (sub.kind !== 'human' || sub.principal !== person) continue;
    if ((await sendOne(deps, sub.connId, ev)) === false) await deps.store.deleteSub(space, sub.connId);
  }
}

async function tick(deps: Deps, space: string, cur: StoredSteps, step: FirstStep) {
  for (let i = 0, c: StoredSteps | null = cur; i < 3 && c; i++) {
    if (typeof c.done[step] === 'number') return;
    const next: StoredSteps = { ...c, version: c.version + 1, done: { ...c.done, [step]: deps.now() } };
    if (await deps.store.putItem(space, KIND, next, c.version)) return void await pushTo(deps, space, c.id, pub(next)!);
    c = await deps.store.getItem<StoredSteps>(space, KIND, c.id);
  }
}

/**
 * The hub saw a step happen in the space: space-wide steps tick every checklist of the space, « lounge » only the
 * writer's (`by`). Never fails the act that triggered it: a store error is logged and dropped.
 */
export async function markFirstStep(deps: Deps, space: string, step: FirstStep, by?: string): Promise<void> {
  try {
    if (SPACE_WIDE.includes(step)) {
      for (const s of await deps.store.listItems<StoredSteps>(space, KIND)) await tick(deps, space, s, step);
    } else if (by) {
      const s = await deps.store.getItem<StoredSteps>(space, KIND, by);
      if (s) await tick(deps, space, s, step);
    }
  } catch (e) { console.error('firststeps_failed', space, step, (e as Error)?.name) }
}

async function human(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(f.type === 'firststeps.get' || f.type === 'firststeps.restart', 'unknown_type');
  need(str(f.client_id, 64) && typeof f.space === 'string');
  need(f.lang === undefined || isWelcomeLang(f.lang));
  const space = await memberSpace(deps, who, f.space);
  if (f.type === 'firststeps.restart') need(!!(await startFirstSteps(deps, space.id, who.id, true)), 'stale');
  const cur = await deps.store.getItem<StoredSteps>(space.id, KIND, who.id);
  // An older client sends no language: its checklist works, the welcome topic waits for a client that says one.
  const steps = cur && f.lang ? await withWelcome(deps, space, cur, f.lang) : cur;
  await reply({ v: 2, type: 'firststeps.state', client_id: f.client_id, space: space.id, steps: pub(steps) });
}

export const firststeps: HubModule = { prefix: 'firststeps', human };
