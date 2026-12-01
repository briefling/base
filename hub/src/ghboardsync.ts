// Flow columns written to a GitHub Project at save (plan « Colonnes du flow synchronisées sur le board », step 3; the
// GitLab side is hub/src/glboardsync.ts, the diff protocol/boardsync.ts). A GitHub board's columns are the options of
// its Status field. After a `flowcfg.save` that stored a version (v >= 1) of a board-driven space with a Project, the job
// `ghboardsync` (GitHub Lambda, the App's token) sends the field's whole option list once (`updateProjectV2Field`):
//   - a state whose column changed since the version before (same key) RENAMES its option, id kept, so the items keep
//     their Status;
//   - a missing column is a new option (no id, grey);
//   - the options are in the flow's order, the orphans after them;
//   - every existing option is sent back WITH ITS ID: `updateProjectV2Field` replaces the list, and an option left out or
//     sent without its id is deleted, with the Status of every item in it (spike on a sandbox Project, Nov 23 2026:
//     with the ids, rename + add + reorder kept every item's value; without them, all items lost theirs).
// A failure never fails the save: the cause (github_scope = the App may not write the Project, github_no_status,
// not_installed, github) is stored and sent as for GitLab (`flowcfg.boardWritten`, `boardWrite` on `flowcfg`).
// Idempotent: one claim per flow version (shared record with GitLab: a space has one board), the write is computed from
// a fresh read, and nothing is sent when the options already match.
import type { BoardWrite, BoardWriteProject } from '../../protocol/boardsync.ts';
import type { FlowState } from '../../protocol/flowcfg.ts';
import { boardSyncOne } from '../../protocol/boardsync.ts';
import { boardDriven, type Deps, type GithubJob } from './router.ts';
import { NOT_INSTALLED, type Forge, type StatusOption } from './forge.ts';
import { defaultFlowDef } from './flowdefault.ts';
import { pollSpace } from './githubJobs.ts';
import { ID, KIND, type StoredSync } from './glboardsync.ts';

export type GhBoardSyncJob = Extract<GithubJob, { kind: 'ghboardsync' }>;
type JobDeps = Deps & { forge: Forge };
/** Colour of an option the hub creates (GitHub requires one of its enum). */
export const OPTION_COLOR = 'GRAY';
const low = (s: string) => s.trim().toLowerCase();

/** The board's name in a write result (as on the Board when the App is missing). */
export const projectPath = (g: { owner: string; project: number }) => `${g.owner} #${g.project}`;

/** The neutral code of a GitHub failure. GraphQL refusals of the App answer 200 with « Resource not accessible by integration ». */
export function ghCode(e: unknown): string {
  const m = (e as Error)?.message ?? '';
  if (m === NOT_INSTALLED || m === 'github_no_status') return m;
  if (/^github_(401|403)\b|not accessible by integration|insufficient|permission/i.test(m)) return 'github_scope';
  if (m === 'github_project_not_found' || /^github_404\b/.test(m)) return 'github_gone';
  return 'github';
}

/**
 * The option list to send so the field carries `states`' columns (prev: the version before, for renames), or null when
 * it already does. Every current option is in it with its id (none is ever dropped). `out` gets what changes.
 */
export function statusOptions(options: readonly StatusOption[], states: readonly FlowState[], prev: readonly FlowState[] | null, out: BoardWriteProject): StatusOption[] | null {
  const diff = boardSyncOne(out.path, states, options.map(o => o.name), prev)!;
  if (!diff.create.length && !diff.rename.length && !diff.reorder) return null;
  const to = new Map(diff.rename.map(r => [low(r.from), r.to]));
  const next: StatusOption[] = [...options.map(o => to.has(low(o.name)) ? { ...o, name: to.get(low(o.name))! } : { ...o }),
    ...diff.create.map(s => ({ name: s.column, color: OPTION_COLOR, description: 'Flow column (briefling)' }))];
  const order = diff.reorder ?? next.map(o => o.name);
  const sorted = order.map(n => next.find(o => o.name === n)!).filter(Boolean);
  // Safety net: an option the order missed goes last rather than being deleted.
  for (const o of next) if (!sorted.includes(o)) sorted.push(o);
  out.renamed.push(...diff.rename.map(r => ({ from: r.from, to: r.to })));
  out.created.push(...diff.create.map(s => s.column));
  out.moved = !!diff.reorder;
  return sorted;
}

/** `ghboardsync`: the Project's Status options written, then the Project read again and the result to the editor. Never throws. */
export async function githubBoardSync(deps: JobDeps, job: GhBoardSyncJob): Promise<'done' | 'failed' | 'duplicate' | 'stale' | 'skipped'> {
  const space = await deps.store.getSpace(job.space);
  if (!space || space.archived || !space.github || !boardDriven(space)) return 'skipped';
  const v = await deps.store.getFlowVersion(job.space, job.version);
  const latest = await deps.store.getFlowVersion(job.space, null);
  if (!v || (latest && latest.version > job.version)) return 'stale';
  const rec = await deps.store.getItem<StoredSync>(job.space, KIND, ID);
  if (rec && rec.flow >= job.version) return 'duplicate';
  if (!(await deps.store.putItem(job.space, KIND, { id: ID, version: (rec?.version ?? 0) + 1, flow: job.version, state: 'running', ...(rec?.write ? { write: rec.write } : {}) } as StoredSync, rec?.version ?? null))) return 'duplicate';
  // The version before: the saved one, else the default flow (version 0: the template's columns on a GitHub board).
  const prev = (job.version > 1 ? (await deps.store.getFlowVersion(job.space, job.version - 1))?.def.states : null) ?? defaultFlowDef().states;
  const { owner, project } = space.github;
  const p: BoardWriteProject = { path: projectPath(space.github), created: [], renamed: [], moved: false };
  try {
    const field = await deps.forge.statusField(owner, project);
    if (!field) throw new Error('github_no_status');
    const options = statusOptions(field.options, v.def.states, prev, p);
    if (options) await deps.forge.setStatusOptions(owner, field.field, options);
  } catch (e) {
    const code = ghCode(e);
    console.error('github_boardsync_failed', JSON.stringify({ space: job.space, code, msg: (e as Error)?.message?.slice(0, 120) }));
    Object.assign(p, { created: [], renamed: [], moved: false, error: code });
  }
  const write: BoardWrite = { version: job.version, at: deps.now(), by: job.by, projects: [p] };
  await deps.store.putItem(job.space, KIND, { id: ID, version: (rec?.version ?? 0) + 2, flow: job.version, state: 'done', write } as StoredSync, (rec?.version ?? 0) + 1);
  // The Project read again (its columns follow), then the result to the saving editor.
  if (!p.error) await pollSpace(deps, job.space).catch(e => console.error('github_poll_failed', job.space, (e as Error)?.message?.slice(0, 200)));
  await deps.sender.send(job.conn, { v: 2, type: 'flowcfg.boardWritten', client_id: job.client_id, space: job.space, write });
  return p.error ? 'failed' : 'done';
}
