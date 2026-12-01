// « Premiers pas » (first steps): the short checklist a newcomer sees in a space, ticked by the
// hub from what really happens, never by hand. Four steps: a member invited, an agent plugged in, a message in the
// Lounge, a plan launched. Kept per space and per person (`SPACE#<s>` / `FSTEP#<person>`), created when Home is first
// opened (standalone: the server's first start and each admin's first sign-in into Home; team hub: a space's creation,
// for its creator) or when the person relaunches it from the menu. A space without the record shows nothing: the
// existing spaces stay as they are (opt-in). Pure helpers shared by the hub (hub/src/firststeps.ts) and the client.

// Order = the order shown: plugging in an assistant comes first, inviting the team is optional
// and last.
// « board » (plan step 5, Nov 24 2026): optional too, « Suivi de board projets avec GitHub ou GitLab » (never « connect
// your git projects »), ticked when a GitHub Project or a GitLab connection is attached to the space.
export const FIRST_STEPS = ['agent', 'lounge', 'plan', 'invite', 'board'] as const;
export type FirstStep = typeof FIRST_STEPS[number];
export const isFirstStep = (x: unknown): x is FirstStep => typeof x === 'string' && (FIRST_STEPS as readonly string[]).includes(x);

/** One person's checklist in one space: `at` = when it was (re)started, `done` = when the hub saw each step (epoch ms).
 *  Space-wide steps (invite, agent, plan) tick every checklist of the space; « lounge » ticks the writer's own. */
export interface FirstSteps { at: number; done: Partial<Record<FirstStep, number>>;
  /** The « Bienvenue » topic opened for this checklist (protocol/welcome.ts); missing until the person's first read. */
  welcome?: string }

/** Steps whose fact concerns the whole space, not only the person who did it. */
export const SPACE_WIDE: readonly FirstStep[] = ['invite', 'agent', 'plan', 'board'];

/** Optional steps: shown, never needed for the checklist to be done (« inviter mon équipe est optionnel »). */
export const OPTIONAL_STEPS: readonly FirstStep[] = ['invite', 'board'];
/** The steps that count: the checklist is done once they are all ticked. */
export const REQUIRED_STEPS: readonly FirstStep[] = FIRST_STEPS.filter(k => !OPTIONAL_STEPS.includes(k));

/** Every required step ticked (the optional ones may be left). */
export const firstStepsDone = (s: FirstSteps): boolean => REQUIRED_STEPS.every(k => typeof s.done[k] === 'number');
/** The next required step to do, in order (null when they are all done). */
export const nextFirstStep = (s: FirstSteps): FirstStep | null => REQUIRED_STEPS.find(k => typeof s.done[k] !== 'number') ?? null;
