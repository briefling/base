// Default flow config (docs/design-flow.md § 15): what an agent piloted by briefling by default gets when its space has
// no flow saved in the editor. The `dev` template with its `dev` role only (assigned by a `dev:<agent>` label, set by a
// human): nothing starts by itself, no PM spec on every new issue, no automatic review. Staff = the agents piloted by
// default in the space. Version 0 (no stored version): the first save in the editor (version 1) replaces it.
// A GitLab board: the states' columns are its lists (`boardColumns`), so an issue in `status::todo` is `ready` with no
// flow to save; the GitLab pass sends the bundle again when the lists change (hub/src/gitlabboard.ts).
import { FLOW_TEMPLATES } from '../../protocol/flow-templates.ts';
import { validateFlow, type FlowDef } from '../../protocol/flowcfg.ts';
import { EMPTY_TEAM, bundleFiles, type BundleFile, type BundleTarget, type FlowTeam } from '../../protocol/flowteam.ts';

export const DEFAULT_FLOW_VERSION = 0;
export const DEFAULT_ROLE = 'dev';

/** Known list names (lowercase, `status::` scope dropped) of each state of the default flow. */
const KNOWN: Record<string, string[]> = {
  backlog: ['backlog', 'icebox', 'triage', 'ideas'],
  ready: ['ready', 'todo', 'to do', 'to-do', 'selected', 'next', 'planned'],
  doing: ['doing', 'in progress', 'in-progress', 'progress', 'wip', 'working', 'in dev'],
  review: ['review', 'in review', 'code review', 'to review', 'reviewing', 'qa'],
  approved: ['to merge', 'approved', 'ready to merge', 'merge', 'accepted'],
  done: ['done', 'closed', 'merged', 'shipped', 'released'],
};
/** States the board's other lists take, in board order (backlog: GitLab's implicit « Open » list has no label). */
const BY_POSITION = ['ready', 'doing', 'review', 'approved', 'done'];
const bare = (l: string) => l.replace(/^.*::/, '').replace(/[_\s]+/g, ' ').trim().toLowerCase();

/**
 * State key -> board list, for the default flow: lists with a known name first (`status::todo` -> ready), then the
 * lists left, in board order, to the states left among BY_POSITION. A state with no list is absent (it keeps the
 * template's column). Pure.
 */
export function boardColumns(lists: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const free = [...new Set(lists.filter(l => l.trim()))];
  for (const [key, names] of Object.entries(KNOWN)) {
    const l = free.find(x => names.includes(bare(x)));
    if (l) { out[key] = l; free.splice(free.indexOf(l), 1); }
  }
  for (const key of BY_POSITION) if (!out[key] && free.length) out[key] = free.shift()!;
  return out;
}

/** The template's `dev` role and the playbooks it uses, nothing else; `lists`: a GitLab board's lists as the columns. */
export function defaultFlowDef(lists: readonly string[] = []): FlowDef {
  const d = structuredClone(FLOW_TEMPLATES.dev);
  const roles = d.roles.filter(r => r.name === DEFAULT_ROLE);
  const used = new Set(roles.flatMap(r => Object.values(r.playbooks)));
  const def = { ...d, roles, playbooks: d.playbooks.filter(p => used.has(p.file)) };
  if (!lists.length) return def;
  const cols = boardColumns(lists);
  const taken = new Set(Object.values(cols).map(c => c.toLowerCase()));
  // A template column equal to a list another state got would make two states share it: that state gets none.
  const states = def.states.map(s => ({ key: s.key, column: cols[s.key] ?? (taken.has(s.column.toLowerCase()) ? `(${s.column})` : s.column) }));
  const out = { ...def, states };
  return validateFlow(out).length ? def : out;
}

export const defaultTeam = (agents: readonly string[]): FlowTeam =>
  ({ ...structuredClone(EMPTY_TEAM), agents: [...agents].sort().map(name => ({ name, roles: [DEFAULT_ROLE], identity: '', limits: {}, sheet: '' })) });

/** The bundle pushed as version 0: config.yml (the space's board and repos), the flow and its playbooks. */
export const defaultBundle = (agents: readonly string[], target: BundleTarget, lists: readonly string[] = []): BundleFile[] =>
  bundleFiles(defaultFlowDef(lists), defaultTeam(agents), target);
