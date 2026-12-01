// Where an issue created from an approved « Create this issue? » card starts: in the column of
// the FIRST state of the space's flow (the saved version, else the default flow v0 on the board's lists), labelled for
// the team's agent on the role that acts on that state, and carrying the human's approval as a hidden marker.
//   - Column: GitLab = that list's label when the project has the list (the implicit « Open » list has none: nothing);
//     GitHub = the Project's Status option of that name. Matched case-insensitively, like the plugin's `state_of`.
//   - Agent: only for a role with an assignment label (`assign: label`, `<role>:{agent}`) acting on the first state; the
//     first agent of the team with that role who is online (an instance in the space serves it), else the first one.
//     A role without a label (`all` = pm, `auto`) needs none: the engine picks its agent. No role acts on that state
//     (default flow v0: dev acts in Ready only): no label, and the thread's line says what to do.
//   - Approval: `<!-- briefling:approved-by=<member> -->` appended to the description, AFTER `publishable` escaped the
//     agent's text (an agent cannot write it). The engine believes it only on an issue whose author is the hub's own
//     writer (GitLab: the token's user, read by the hub in board.read; GitHub: a `trusted_bots` login, read by the
//     plugin): it then lifts « created by an agent: waits for a human signal » (hermes-plugin flow/events.py).
import type { FlowDef } from '../../protocol/flowcfg.ts';
import type { FlowAgent } from '../../protocol/flowteam.ts';
import { visibleAgents } from '../../protocol/memory.ts';
import type { Deps, Space } from './router.ts';
import { autoAgents } from './flowhub.ts';
import { defaultFlowDef, DEFAULT_ROLE } from './flowdefault.ts';
import { gitlabDriven } from './gitlabdriver.ts';
import { gitlabLists } from './gitlabboard.ts';

/** Hidden approval marker (HTML comment: GitHub and GitLab do not render it, briefling's cards strip it). */
export const APPROVED_RE = /<!-- briefling:approved-by=([A-Za-z0-9_-]{1,64}) -->/;
export const approvedMark = (by: string) => /^[A-Za-z0-9_-]{1,64}$/.test(by) ? `\n\n<!-- briefling:approved-by=${by} -->` : '';
/** The approver named by the marker of `body`, '' when none. */
export const approvedBy = (body: unknown) => APPROVED_RE.exec(String(body ?? ''))?.[1] ?? '';

/** Where the new issue starts. `role`/`agent`: the assignment label to set (`role:agent`); `nobody`: no role acts there. */
export interface IssueStart { state: string; column: string; role?: string; agent?: string; nobody: boolean }

/** Pure: the first state of `def`, the labelled role acting on it and its agent among `team` (`online` first). */
export function pickStart(def: FlowDef, team: readonly FlowAgent[], online: ReadonlySet<string>): IssueStart | null {
  const first = def.states[0];
  if (!first) return null;
  const acting = def.roles.filter(r => r.assign !== 'human' && (r.on[first.key] ?? []).length > 0);
  const out: IssueStart = { state: first.key, column: first.column, nobody: acting.length === 0 };
  const labelled = acting.find(r => r.assign === 'label');
  if (!labelled) return out;
  const staff = team.filter(a => a.roles.includes(labelled.name)).map(a => a.name);
  const agent = staff.find(a => online.has(a)) ?? staff[0];
  return agent ? { ...out, role: labelled.name, agent } : out;
}

/** Agents served by an instance connected to the space. */
async function onlineAgents(deps: Pick<Deps, 'store'>, space: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const sub of await deps.store.listSubs(space)) {
    if (sub.kind !== 'instance') continue;
    for (const a of (await deps.store.getInstance(sub.principal))?.agents ?? []) out.add(a);
  }
  return out;
}

/** The space's start: its latest flow version (else the default flow and the agents piloted by default). */
export async function issueStart(deps: Pick<Deps, 'store'>, s: Space): Promise<IssueStart | null> {
  const v = await deps.store.getFlowVersion(s.id, null);
  const def = v?.def ?? defaultFlowDef(gitlabDriven(s) ? await gitlabLists(deps, s.id) : []);
  const team = (v?.team.agents ?? (await autoAgents(deps, s)).map(name => ({ name, roles: [DEFAULT_ROLE], identity: '', limits: {}, sheet: '' })))
    .filter(a => visibleAgents(s).includes(a.name));
  return pickStart(def, team, await onlineAgents(deps, s.id));
}

/** The project's label naming `agent` for `role` (either form, its exact name), else a new one in the project's form. */
export function roleLabel(projectLabels: readonly string[], role: string, agent: string): { name: string; create: boolean } {
  const own = projectLabels.find(l => [`${role}:${agent}`, `${role}::${agent}`].includes(l.toLowerCase()));
  if (own) return { name: own, create: false };
  const scoped = projectLabels.some(l => l.toLowerCase().startsWith(`${role}::`));
  return { name: `${role}${scoped ? '::' : ':'}${agent}`, create: true };
}

/** The end of the thread's line: where the issue starts and for whom, or why nobody will take it. */
export function startNote(st: IssueStart | null, column: string | null, label: string | null): string {
  if (!st) return '';
  const where = column ? ` It starts in « ${column} »` : '';
  if (st.nobody) return `${where}${where ? '.' : ''} Nobody acts on « ${st.column} » in the flow: add a role (e.g. pm) on that state in Settings › Work › Workflow, or set a label with « + Label ».`.replace(/^ /, ' ');
  if (label) return `${where || ' It is'} assigned to ${st.agent} (${label}).`;
  return where ? `${where}.` : '';
}
