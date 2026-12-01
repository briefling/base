// Flow columns written to the GitLab board at save (plan « Colonnes du flow synchronisées sur le board », step 2; the diff
// is protocol/boardsync.ts, step 1). After a `flowcfg.save` that stored a version (v >= 1) of a GitLab-driven space, the
// job `glboardsync` makes each connected project's first board carry the flow's columns, with the space's token
// (hub/src/gitlab.ts), never an agent's:
//   - the board is created when the project has none;
//   - a state whose column changed since the version before (same key) RENAMES its list's label (`PUT labels/:id`
//     `new_name`), so the issues follow; a label of an ancestor group is not renamed (`gitlab_group_label`);
//   - a missing column gets its label (created when the project lacks it, never by GitLab's silent creation) and a list;
//   - the lists are moved to the flow's order (`position`), the orphans after them;
//   - nothing is ever deleted: a list no state names stays (the editor shows it grey).
// A failure (401 gitlab_token, 403 gitlab_scope: a read_api token, 404…) never fails the save: the cause is stored per
// project and sent to the editor (`flowcfg.boardWritten`, and `boardWrite` on `flowcfg`), the columns stay red.
// Queued to the GitHub Lambda on the team hub (no App needed), inline on a standalone server. Idempotent: one claim per
// flow version (a redelivery stops on it), and every write is computed from a fresh read, so a second run writes nothing.
import type { BoardWrite, BoardWriteProject } from '../../protocol/boardsync.ts';
import type { FlowState } from '../../protocol/flowcfg.ts';
import { boardSyncOne } from '../../protocol/boardsync.ts';
import { boardDriven, type Deps, type GithubJob, type Space } from './router.ts';
import { gitlabConn, type StoredGitlab } from './gitlab.ts';
import { gitlabDriven } from './gitlabdriver.ts';
import { gitlabLists, pollGitlabSpace } from './gitlabboard.ts';
import { call, fetchOf, pidOf } from './gitlabwrites.ts';
import { defaultFlowDef } from './flowdefault.ts';

export type BoardSyncJob = Extract<GithubJob, { kind: 'glboardsync' }>;
export const KIND = 'BOARDSYNC';
export const ID = 'last';
/** Colour of a list label the hub creates (GitLab requires one). */
export const LIST_COLOR = '#8b95a1';
/** Name of the board created on a project that has none. */
export const BOARD_NAME = 'Development';
const LABELS_MAX = 100;
export interface StoredSync { id: string; version: number; flow: number; state: 'running' | 'done'; write?: BoardWrite }
type Fetch = typeof fetch;
const low = (s: string) => s.trim().toLowerCase();

/** The last board write of a space (for the editor), null when none ran. */
export async function lastBoardWrite(deps: Pick<Deps, 'store'>, space: string): Promise<BoardWrite | null> {
  return (await deps.store.getItem<StoredSync>(space, KIND, ID))?.write ?? null;
}

/** After a stored version: the job, queued on the team hub, inline on standalone. Nothing for a space not driven by GitLab.
 *  A board-driven GitHub Project: `ghboardsync` (hub/src/ghboardsync.ts), team hub only (the App lives in its Lambda). */
export async function boardSyncAfterSave(deps: Deps, space: Space, version: number, by: string, conn: string, client_id: string) {
  if (space.github) {
    if (boardDriven(space) && deps.queueGithub) await deps.queueGithub({ kind: 'ghboardsync', id: `${space.id}:${version}`, space: space.id, version, by, conn, client_id });
    return;
  }
  if (!gitlabDriven(space) || !(await gitlabConn(deps, space.id))) return;
  const job: BoardSyncJob = { kind: 'glboardsync', id: `${space.id}:${version}`, space: space.id, version, by, conn, client_id };
  if (deps.queueGithub) return void await deps.queueGithub(job);
  console.log('gitlab_glboardsync', space.id, await gitlabBoardSync(deps, job).catch(e => { console.error('gitlab_glboardsync_failed', space.id, (e as Error)?.message?.slice(0, 200)); return 'failed' }));
}

/** First board of a project (lowest id) with its label lists in board order; null when it has none. */
interface GlList { id: number; name: string; label: number }
async function readBoard(f: Fetch, conn: StoredGitlab, pid: string | number): Promise<{ id: number; lists: GlList[] } | null> {
  const boards = await call(f, conn, `/projects/${pid}/boards`);
  const board = (Array.isArray(boards) ? boards : []).slice().sort((a: any, b: any) => (a?.id ?? 0) - (b?.id ?? 0))[0];
  if (!board) return null;
  const lists = (Array.isArray(board.lists) ? board.lists : []).filter((l: any) => typeof l?.label?.name === 'string' && l.label.name)
    .slice().sort((a: any, b: any) => (a?.position ?? 0) - (b?.position ?? 0))
    .map((l: any): GlList => ({ id: Number(l.id), name: String(l.label.name), label: Number(l.label.id) }));
  return { id: Number(board.id), lists };
}

/**
 * One project: what the flow's `states` need on its board, written. `prev`: the states of the version before (renames).
 * Throws the GitLab code of the first refused call; what was written before it stays (the next save goes on from there).
 */
export async function syncProject(f: Fetch, conn: StoredGitlab, path: string, states: readonly FlowState[], prev: readonly FlowState[] | null): Promise<BoardWriteProject> {
  const pid = pidOf(conn, path);
  if (!pid) throw new Error('gitlab_gone');
  const out: BoardWriteProject = { path, created: [], renamed: [], moved: false };
  let board = await readBoard(f, conn, pid);
  if (!board) {
    const b = await call(f, conn, `/projects/${pid}/boards`, { method: 'POST', body: { name: BOARD_NAME } });
    board = { id: Number(b?.id), lists: [] };
    out.board = true;
  }
  const bid = board.id;
  const diff = boardSyncOne(path, states, board.lists.map(l => l.name), prev)!;
  if (diff.rename.length || diff.create.length) {
    const raw = await call(f, conn, `/projects/${pid}/labels?per_page=${LABELS_MAX}&include_ancestor_groups=true`);
    const labels = (Array.isArray(raw) ? raw : []).filter((l: any) => typeof l?.name === 'string' && l.name);
    const labelOf = (name: string) => labels.find((l: any) => low(l.name) === low(name));
    const addList = async (label: any) => {
      await call(f, conn, `/projects/${pid}/boards/${bid}/lists`, { method: 'POST', body: { label_id: label.id } });
      out.created.push(String(label.name));
    };
    for (const r of diff.rename) {
      const from = labelOf(r.from), to = labelOf(r.to);
      // The new name is already a label of the project (not a list): its list is added, the old one stays an orphan
      // (renaming would collide, and merging two labels moves issues the human did not pick).
      if (to) { await addList(to); continue; }
      if (!from || from.is_project_label === false) throw new Error('gitlab_group_label');
      await call(f, conn, `/projects/${pid}/labels/${from.id}`, { method: 'PUT', body: { new_name: r.to } });
      from.name = r.to;
      out.renamed.push({ from: r.from, to: r.to });
    }
    for (const s of diff.create) {
      let label = labelOf(s.column);
      if (!label) {
        // Explicit creation; refused (a race, a redelivery): go on only if the project has it now.
        try { label = await call(f, conn, `/projects/${pid}/labels`, { method: 'POST', body: { name: s.column, color: LIST_COLOR, description: `Flow column (briefling)` } }); }
        catch (e) {
          if ((e as Error)?.message !== 'gitlab') throw e;
          const again = await call(f, conn, `/projects/${pid}/labels?per_page=${LABELS_MAX}&include_ancestor_groups=true`);
          label = (Array.isArray(again) ? again : []).find((l: any) => low(String(l?.name ?? '')) === low(s.column));
          if (!label) throw e;
        }
        labels.push(label);
      }
      await addList(label);
    }
    board = (await readBoard(f, conn, pid)) ?? board;
  }
  // The flow's order: its states' lists first, then the orphans in their board order. One move per misplaced list.
  const cur = board.lists.slice();
  const want = [...states.map(s => cur.find(l => low(l.name) === low(s.column))).filter((l): l is GlList => !!l), ...cur.filter(l => !states.some(s => low(s.column) === low(l.name)))];
  for (let i = 0; i < want.length; i++) {
    if (cur[i]?.id === want[i].id) continue;
    await call(f, conn, `/projects/${pid}/boards/${bid}/lists/${want[i].id}`, { method: 'PUT', body: { position: i } });
    cur.splice(cur.findIndex(l => l.id === want[i].id), 1);
    cur.splice(i, 0, want[i]);
    out.moved = true;
  }
  return out;
}

/** `glboardsync`: every connected project, then the board read again and the result to the editor. Never throws. */
export async function gitlabBoardSync(deps: Deps, job: BoardSyncJob): Promise<'done' | 'failed' | 'duplicate' | 'stale' | 'skipped'> {
  const space = await deps.store.getSpace(job.space);
  const conn = await gitlabConn(deps, job.space);
  if (!space || space.archived || !gitlabDriven(space) || !conn) return 'skipped';
  const v = await deps.store.getFlowVersion(job.space, job.version);
  const latest = await deps.store.getFlowVersion(job.space, null);
  if (!v || (latest && latest.version > job.version)) return 'stale'; // a later save has its own job
  // Claim this version (SQS delivers at least once): a run already started for it or a later one stops here.
  const rec = await deps.store.getItem<StoredSync>(job.space, KIND, ID);
  if (rec && rec.flow >= job.version) return 'duplicate';
  if (!(await deps.store.putItem(job.space, KIND, { id: ID, version: (rec?.version ?? 0) + 1, flow: job.version, state: 'running', ...(rec?.write ? { write: rec.write } : {}) } as StoredSync, rec?.version ?? null))) return 'duplicate';
  const prev = (job.version > 1 ? (await deps.store.getFlowVersion(job.space, job.version - 1))?.def.states : null) ?? defaultFlowDef(await gitlabLists(deps, job.space)).states;
  const f = fetchOf(deps);
  const projects: BoardWriteProject[] = [];
  for (const r of conn.status.repos) {
    try { projects.push(await syncProject(f, conn, r.path, v.def.states, prev)); }
    catch (e) {
      const code = (e as Error)?.message ?? 'gitlab';
      console.error('gitlab_boardsync_failed', JSON.stringify({ space: job.space, path: r.path, code: code.slice(0, 40) }));
      projects.push({ path: r.path, created: [], renamed: [], moved: false, error: /^gitlab(_[a-z_]+)?$/.test(code) ? code : 'gitlab' });
    }
  }
  const write: BoardWrite = { version: job.version, at: deps.now(), by: job.by, projects };
  await deps.store.putItem(job.space, KIND, { id: ID, version: (rec?.version ?? 0) + 2, flow: job.version, state: 'done', write } as StoredSync, (rec?.version ?? 0) + 1);
  // The board read again: `lists` (and the editor's diff) follow what was written; the Board is broadcast if it changed.
  await pollGitlabSpace(deps, job.space, true).catch(e => console.error('gitlab_poll_failed', job.space, (e as Error)?.message?.slice(0, 200)));
  await deps.sender.send(job.conn, { v: 2, type: 'flowcfg.boardWritten', client_id: job.client_id, space: job.space, write });
  return projects.some(p => p.error) ? 'failed' : 'done';
}
