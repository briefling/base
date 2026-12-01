// « Premiers pas » (first steps), client rules: the checklist the hub keeps per space and person
// (protocol/firststeps.ts, hub/src/firststeps.ts) shown at the top of the space's Bar, in business words, each line
// leading to the screen where it is done. The hub ticks the lines from what really happens; the client never does.
// DOM-free, tested in client/test/firststeps.test.ts; the view is client/src/firststepsview.ts.
import { FIRST_STEPS, OPTIONAL_STEPS, firstStepsDone, nextFirstStep, type FirstStep, type FirstSteps } from '../../protocol/firststeps.ts';

/** Where a line leads: Settings › Members (invitation link), Settings › Agents, the Bar's composer. */
export type FsTarget = 'members' | 'agents' | 'lounge' | 'work';
export interface FsRow {
  step: FirstStep;
  done: boolean;
  /** The first line not done yet: highlighted. */
  next: boolean;
  /** The screen to open; null = only a space admin can do it (the line says to ask one). */
  target: FsTarget | null;
  /** Cannot be done yet: a first thread needs an assistant plugged in first. */
  blocked: boolean;
  /** Optional (inviting the team): marked so, left out of the count. */
  optional: boolean;
}

/** The lines in order. `admin` = I can open the space's Settings; `agentOn` = an agent of the space is connected now. */
export function fsRows(s: FirstSteps, o: { admin: boolean; agentOn: boolean }): FsRow[] {
  // No assistant connected yet and that step left: it comes first (the fallback line says « plug one in first »).
  const next = !o.agentOn && typeof s.done.agent !== 'number' ? 'agent' : nextFirstStep(s);
  return FIRST_STEPS.map(step => {
    const done = typeof s.done[step] === 'number';
    const target: FsTarget | null = step === 'invite' ? (o.admin ? 'members' : null) : step === 'agent' ? (o.admin ? 'agents' : null) : step === 'board' ? (o.admin ? 'work' : null) : 'lounge';
    return { step, done, next: step === next, target, blocked: !done && step === 'plan' && !o.agentOn, optional: OPTIONAL_STEPS.includes(step) };
  });
}

/** How the block shows: the list while a required step is left, one folded line once they are done, nothing once it
 *  was hidden — « Hide » works at any time, done or not. `hiddenAt` = the `at` of the checklist
 *  hidden on this device: a relaunch starts a new one, shown again. */
export function fsMode(s: FirstSteps | null | undefined, hiddenAt: string | null): 'open' | 'folded' | 'hidden' {
  if (!s || hiddenAt === String(s.at)) return 'hidden';
  return firstStepsDone(s) ? 'folded' : 'open';
}

/** The counter « n of total »: the required steps only. */
export const fsCount = (rows: readonly FsRow[]) => ({ n: rows.filter(r => !r.optional && r.done).length, total: rows.filter(r => !r.optional).length });

/** The fallback line « plug in an assistant first »: no agent connected and the first thread still to open. */
export const fsNoAgent = (s: FirstSteps, agentOn: boolean): boolean => !agentOn && typeof s.done.plan !== 'number';

export const fsHiddenKey = (space: string) => `briefling.fsteps.${space}`;

/** Space the menu's « Relaunch the tutorial » acts on: the one on screen, else Home when I am in it, else my first. */
export function fsRestartSpace(current: string | null, mine: readonly string[]): string | null {
  if (current && mine.includes(current)) return current;
  return mine.includes('home') ? 'home' : mine[0] ?? null;
}
