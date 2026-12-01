// Flow columns ↔ board lists (plan « Colonnes du flow synchronisées sur le board », step 1): what a save of the flow
// would change on each board. Pure and forge-neutral (a GitLab list label or a GitHub Status option is a name), DOM-free:
// the hub computes it for the editor (`flowcfg.boardSync`) and will apply it at save (step 2); the editor recomputes it on
// its unsaved def from `flowcfg.boardLists` (step 4). Nothing here writes.
//
// Rules: names compare case-insensitively, like the plugin's `state_of` (flow/config.py), so a
// case-only change is no change; a state whose column changed since the previous version (same key) RENAMES its list,
// so the issues follow, instead of creating a second one; a list is never deleted: one no state names is an orphan (its
// issues are ignored by the flow); a board never read gives nothing to do and no warning.
import type { FlowState } from './flowcfg.ts';

/** One board's lists as last read (board order); GitLab: one entry per connected project. */
export interface BoardLists { path: string; lists: string[] }
/** create: states with no list, created (in flow order). rename: the state's list renamed `from` → `to` (its previous
 *  column; the board holds `from`, not `to`). reorder: the board's order after create and rename when it differs from
 *  the flow's (states' columns in flow order, then the orphans in their board order), else null. orphans: lists no state
 *  names. missing: the states' columns the board lacks now (create + rename targets), shown red before the save. */
export interface BoardSyncProject {
  path: string;
  create: FlowState[];
  rename: { key: string; from: string; to: string }[];
  reorder: string[] | null;
  orphans: string[];
  missing: string[];
}
export interface BoardSync { projects: BoardSyncProject[] }
/** What the hub wrote on one board at a save (hub/src/glboardsync.ts): board created, lists created (labels created when
 *  missing), labels renamed, lists moved; error: the GitLab code that stopped it (gitlab_scope = a read_api token,
 *  gitlab_token, gitlab_gone, gitlab_group_label = the list's label belongs to a group, gitlab), what came before stays. */
export interface BoardWriteProject { path: string; board?: true; created: string[]; renamed: { from: string; to: string }[]; moved: boolean; error?: string }
/** The board write of one saved flow version. */
export interface BoardWrite { version: number; at: number; by: string; projects: BoardWriteProject[] }

const low = (s: string) => s.trim().toLowerCase();

/** The diff for one board. `lists` null = never read: nothing. `prev`: the states of the version before (renames). */
export function boardSyncOne(path: string, states: readonly FlowState[], lists: readonly string[] | null, prev: readonly FlowState[] | null = null): BoardSyncProject | null {
  if (!lists) return null;
  const board = lists.filter(l => l.trim());
  const has = (name: string) => board.find(l => low(l) === low(name));
  const was = new Map((prev ?? []).map(s => [s.key, s.column]));
  const create: FlowState[] = [];
  const rename: BoardSyncProject['rename'] = [];
  const missing: string[] = [];
  const renamed = new Set<string>();
  // A list another state names now is kept for that state, never renamed away from it.
  const named = new Set(states.map(s => low(s.column)));
  for (const s of states) {
    if (has(s.column)) continue;
    missing.push(s.column);
    const old = was.get(s.key);
    const from = old !== undefined && low(old) !== low(s.column) ? has(old) : undefined;
    if (from && !named.has(low(from)) && !renamed.has(low(from))) { rename.push({ key: s.key, from, to: s.column }); renamed.add(low(from)); }
    else create.push({ key: s.key, column: s.column });
  }
  const orphans = board.filter(l => !named.has(low(l)) && !renamed.has(low(l)));
  // The board after the writes: renames in place, creates appended (where GitLab puts a new list).
  const to = new Map(rename.map(r => [low(r.from), r.to]));
  const after = [...board.map(l => to.get(low(l)) ?? l), ...create.map(s => s.column)];
  const want = [...states.map(s => after.find(l => low(l) === low(s.column))!), ...orphans];
  const reorder = after.length === want.length && after.every((l, i) => l === want[i]) ? null : want;
  return { path, create, rename, reorder, orphans, missing };
}

/** The diff for every board (one per GitLab project). `boards` null = never read: nothing. */
export function boardSync(states: readonly FlowState[], boards: readonly BoardLists[] | null, prev: readonly FlowState[] | null = null): BoardSync {
  const projects = (boards ?? []).map(b => boardSyncOne(b.path, states, b.lists, prev)).filter((p): p is BoardSyncProject => !!p);
  return { projects };
}

/** Nothing to write on any board (the editor shows no preview, the save queues no job). */
export const boardSyncEmpty = (d: BoardSync) => d.projects.every(p => !p.create.length && !p.rename.length && !p.reorder);
