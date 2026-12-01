// Routines in the Reminders view (tile « Routines », client/src/routinesview.ts): the editor's form, the summary line,
// the rows of a selection and the next runs shown in Today and Scheduled (pure, tested). Rules in protocol/routines.ts.
import { INBOX } from '../../protocol/reminders.ts';
import { nextRun, routineIn, routineList, WEEKDAYS, type Routine, type RoutineDraft } from '../../protocol/routines.ts';

/** The editor: a new routine (`id` absent) or an edit of `version`. */
export interface RoutineForm extends RoutineDraft { id?: string; version?: number }

export const newRoutine = (agent: string, list: string = INBOX): RoutineForm => ({ name: '', instruction: '', agent, days: [...WEEKDAYS], time: '08:30', active: true, ...(list !== INBOX ? { list } : {}) });
export const editRoutine = (r: Routine): RoutineForm => ({ id: r.id, version: r.version, name: r.name, instruction: r.instruction, agent: r.agent, days: [...r.days], time: r.time, active: r.active,
  ...(r.radar ? { radar: true } : {}), ...(r.list && r.list !== INBOX ? { list: r.list } : {}) });

export const toggleDay = (f: RoutineForm, d: number): RoutineForm =>
  ({ ...f, days: f.days.includes(d) ? f.days.filter(x => x !== d) : [...f.days, d].sort((a, b) => a - b) });

/** What is missing before saving (null = ready): the hub checks the same rules (routineIn). */
export function routineFormError(f: RoutineForm, agents: string[]): 'name' | 'instruction' | 'days' | 'time' | 'agent' | null {
  if (!f.name.trim()) return 'name';
  if (!f.instruction.trim()) return 'instruction';
  if (!f.days.length) return 'days';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time)) return 'time';
  if (!agents.includes(f.agent)) return 'agent';
  return routineIn(f) ? null : 'name';
}

/** The `routine.save` frame of the form. */
export const routinePayload = (f: RoutineForm, space: string, client_id: string) => ({ type: 'routine.save', client_id, space,
  ...(f.id ? { id: f.id, version: f.version } : {}), name: f.name.trim(), instruction: f.instruction.trim(), agent: f.agent, days: f.days, time: f.time, active: f.active,
  ...(f.radar ? { radar: true } : {}), ...(f.list && f.list !== INBOX ? { list: f.list } : {}) });

/** Days of the row: « Every day », runs of 3 days or more as a range (« Mon–Fri »), else the short names (`names[d]`,
 *  1 = Monday): « Mon–Wed, Sat », « Mon, Sun ». */
export function daysText(days: number[], names: string[], everyDay: string): string {
  const ds = [...new Set(days)].sort((a, b) => a - b);
  if (ds.length === 7) return everyDay;
  const out: string[] = [];
  for (let i = 0; i < ds.length;) {
    let j = i; while (j + 1 < ds.length && ds[j + 1] === ds[j] + 1) j++;
    out.push(...(j - i >= 2 ? [`${names[ds[i]]}–${names[ds[j]]}`] : ds.slice(i, j + 1).map(d => names[d])));
    i = j + 1;
  }
  return out.join(', ');
}

/** Selection of the view a routine shows in: the Routines tile (all of them) or its list (`list:<id>`). */
export function routinesShown(rs: readonly Routine[], sel: string, known: readonly string[]): Routine[] {
  const list = sel.startsWith('list:') ? sel.slice(5) : null;
  const pick = sel === 'routines' ? [...rs] : list !== null ? rs.filter(r => routineList(r, known) === list) : [];
  return pick.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The next run of each active routine (Europe/Paris day), soonest first: Today shows those of `today`, Scheduled all. */
export function nextRuns(rs: readonly Routine[], now: number): { r: Routine; date: string; at: number }[] {
  return rs.flatMap(r => { const n = nextRun(r, now); return n ? [{ r, ...n }] : []; }).sort((a, b) => a.at - b.at || a.r.id.localeCompare(b.r.id));
}

/** Count of the Routines tile: the active ones. */
export const activeRoutines = (rs: readonly Routine[]) => rs.filter(r => r.active).length;
