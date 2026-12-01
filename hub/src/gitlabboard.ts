// Board of a space connected to GitLab (GitLab boards plan, step 3; the connection is hub/src/gitlab.ts). Read only:
// the hub reads, with the space's token, the first issue board of each connected project (its lists are labels, often
// scoped `status::x`), the open issues and the open merge requests, and turns them into the Board's items
// (`GhSnapshot`, `forge: 'gitlab'`): an item's status is the first list label it carries, in the board's order, and
// that label is left out of its label chips (GitHub's Status is not a label either). The client shows them with the
// same List and Columns modes as a GitHub Project.
// When: no EventBridge poll (the GitHub Lambda holds no GitLab token). A member opening the Board asks for a read
// (`glboard.read`); the hub reads GitLab at most once per READ_EVERY_MS per space, otherwise answers the stored
// snapshot. A save of the connection reads it at once (best effort), its removal drops it. A space with a GitHub
// Project keeps it: the GitLab board is shown only when no GitHub Project is attached.
import type { GhItem, GhSnapshot, HubFrame, Principal } from '../../protocol/frames.ts';
import type { BoardLists } from '../../protocol/boardsync.ts';
import { broadcast, memberSpace, modOn, need, str, type Deps } from './router.ts';
import { gitlabConn, gitlabApi, glFetch, type GitlabCall } from './gitlab.ts';
import type { HubModule } from './modules.ts';
import { gitlabDriven, syncGitlab } from './gitlabdriver.ts';
import { issueKey } from './board.ts';
import { pushDefaultFlow } from './flowhub.ts';
import { logError, errOf } from './log.ts';

const KIND = 'GITLAB';
const ID = 'board';
/** A member's read is answered from the stored snapshot when it is younger than this. */
export const READ_EVERY_MS = 60_000;
/** Items of one project (one page of issues, one of MRs). */
const PER_PAGE = 100;
// synced: start of the last issue sync (board driver); lists: the board's lists (board order, all projects), which the
// default flow takes as its columns (hub/src/flowdefault.ts).
// boards: each project's lists (board order), the flow ↔ board diff (protocol/boardsync.ts) is per project.
interface StoredBoard { id: string; version: number; snap: GhSnapshot; synced?: number; lists?: string[]; boards?: BoardLists[] }
type Fetch = typeof fetch;
type Reply = (f: HubFrame) => Promise<boolean>;

/** The stored GitLab board of a space, null when never read (or disconnected). */
export async function gitlabSnapshot(deps: Pick<Deps, 'store'>, space: string): Promise<GhSnapshot | null> {
  return (await deps.store.getItem<StoredBoard>(space, KIND, ID))?.snap ?? null;
}
/** What `synced` gives the Board of a space without a GitHub Project: the stored GitLab snapshot, or an empty one
 *  while a connection was never read (its entry then shows, and opening it asks for the first read); null = no GitLab. */
export async function gitlabBoardOf(deps: Pick<Deps, 'store'>, space: string): Promise<GhSnapshot | null> {
  const snap = await gitlabSnapshot(deps, space);
  if (snap) return snap;
  const conn = await gitlabConn(deps, space);
  return conn ? { space, at: conn.status.at, project: { title: conn.status.repos[0]?.path ?? 'GitLab', url: conn.status.repos[0]?.url ?? conn.base }, items: [], forge: 'gitlab' } : null;
}
/** The board's lists of the last good read (board order), [] when never read. */
export async function gitlabLists(deps: Pick<Deps, 'store'>, space: string): Promise<string[]> {
  return (await deps.store.getItem<StoredBoard>(space, KIND, ID))?.lists ?? [];
}
/** Each project's lists of the last good read, null when never read (or read before `boards` was stored: no diff). */
export async function gitlabBoards(deps: Pick<Deps, 'store'>, space: string): Promise<BoardLists[] | null> {
  return (await deps.store.getItem<StoredBoard>(space, KIND, ID))?.boards ?? null;
}
export const dropGitlabBoard = (deps: Pick<Deps, 'store'>, space: string) => deps.store.deleteItem(space, KIND, ID);

/** GitLab gives `#8b95a1`: 6 lowercase hex digits, '' for anything else (the colour becomes a CSS class on the client). */
const hex = (c: unknown) => { const x = typeof c === 'string' ? c.replace(/^#/, '').toLowerCase() : ''; return /^[0-9a-f]{6}$/.test(x) ? x : ''; };
/** `labels` of an issue or MR read `with_labels_details`: name + colour; a plain name (older instance) has no colour. */
export const labelsOf = (raw: unknown): { name: string; color: string }[] => Array.isArray(raw)
  ? raw.map((l: any) => typeof l === 'string' ? { name: l, color: '' } : { name: String(l?.name ?? ''), color: hex(l?.color) }).filter(l => l.name) : [];

/**
 * Items of one project: open issues, then open MRs, each placed in the first board list whose label it carries
 * (`lists` in board order), that label left out of its chips. Pure: the tests feed it GitLab's JSON.
 */
export function mapGitlab(path: string, lists: string[], issues: any[], mrs: any[]): GhItem[] {
  const item = (x: any, kind: 'issue' | 'pr'): GhItem => {
    const ls = labelsOf(x.labels);
    const status = lists.find(l => ls.some(x => x.name === l)) ?? null;
    const rest = ls.filter(l => l.name !== status);
    const draft = kind === 'pr' && (x.draft === true || x.work_in_progress === true);
    return { id: `gl:${path}:${kind === 'pr' ? '!' : '#'}${x.iid}`, kind, title: String(x.title ?? '').slice(0, 300), status, state: draft ? 'DRAFT' : 'OPEN',
      number: Number(x.iid) || undefined, url: typeof x.web_url === 'string' ? x.web_url : undefined, repo: path,
      assignees: (Array.isArray(x.assignees) ? x.assignees : []).map((a: any) => String(a?.username ?? '')).filter(Boolean),
      ...(rest.length ? { labels: rest.map(l => l.name), labelColors: rest.map(l => l.color) } : {}) };
  };
  return [...issues.filter(x => x?.state === 'opened').map(x => item(x, 'issue')), ...mrs.filter(x => x?.state === 'opened').map(x => item(x, 'pr'))];
}

/** Items sorted by the lists' order (the client groups in order of appearance), the no-status ones last. */
function byList(items: GhItem[], lists: string[]): GhItem[] {
  const rank = (i: GhItem) => i.status === null ? lists.length : lists.indexOf(i.status);
  return items.map((i, k) => ({ i, k })).sort((a, b) => rank(a.i) - rank(b.i) || a.k - b.k).map(x => x.i);
}

/** What one project gave: its board lists (board order) and the raw open issues (the board driver maps them again). */
export interface GitlabProjectRead { r: { path: string; id: number; url: string }; lists: string[]; issues: any[] }

/** Reads the board of every connected project (in parallel). Throws the GitLab error code of the first failure. */
export async function readGitlabBoard(f: Fetch, base: string, token: string, repos: { path: string; id: number; url: string }[], space: string, now: number): Promise<GhSnapshot> {
  return (await readGitlab(f, { base, token }, repos, space, now)).snap;
}
export async function readGitlab(f: Fetch, c: GitlabCall, repos: { path: string; id: number; url: string }[], space: string, now: number): Promise<{ snap: GhSnapshot; per: GitlabProjectRead[]; lists: string[] }> {
  const get = async (p: string) => {
    const r = await gitlabApi(f, c, p);
    if (!r.ok) throw new Error(r.status === 401 ? 'gitlab_token' : 'gitlab_repo');
    return r.body;
  };
  const per = await Promise.all(repos.map(async r => {
    const pid = r.id || encodeURIComponent(r.path);
    const [boards, issues, mrs] = await Promise.all([get(`/projects/${pid}/boards`),
      get(`/projects/${pid}/issues?state=opened&with_labels_details=true&per_page=${PER_PAGE}&order_by=updated_at`),
      get(`/projects/${pid}/merge_requests?state=opened&with_labels_details=true&per_page=${PER_PAGE}&order_by=updated_at`)]);
    // The first board (lowest id: the project's default one). Lists of another kind (assignee, milestone) have no label.
    const board = (Array.isArray(boards) ? boards : []).slice().sort((a: any, b: any) => (a?.id ?? 0) - (b?.id ?? 0))[0];
    const lists = (Array.isArray(board?.lists) ? board.lists : []).slice().sort((a: any, b: any) => (a?.position ?? 0) - (b?.position ?? 0))
      .map((l: any) => l?.label?.name).filter((n: unknown): n is string => typeof n === 'string' && !!n);
    return { r, board, lists, issues: Array.isArray(issues) ? issues : [], items: mapGitlab(r.path, lists, Array.isArray(issues) ? issues : [], Array.isArray(mrs) ? mrs : []) };
  }));
  // Columns of several projects: the first project's order, then the lists the others add.
  const lists = [...new Set(per.flatMap(p => p.lists))];
  const first = per[0];
  const title = first ? `${first.r.path}${first.board?.name ? ` · ${first.board.name}` : ''}${per.length > 1 ? ` +${per.length - 1}` : ''}` : 'GitLab';
  const url = first ? (first.board?.id ? `${first.r.url}/-/boards/${first.board.id}` : first.r.url) : c.base;
  return { snap: { space, at: now, project: { title, url }, items: byList(per.flatMap(p => p.items), lists), forge: 'gitlab' }, per, lists };
}

/** Reads GitLab now and stores the snapshot (a failure keeps the last good items, `error: 'gitlab'`). Null: not connected. */
export async function refreshGitlabBoard(deps: Deps, space: string): Promise<GhSnapshot | null> {
  const conn = await gitlabConn(deps, space);
  if (!conn) return null;
  const prev = await deps.store.getItem<StoredBoard>(space, KIND, ID);
  let snap: GhSnapshot;
  const start = deps.now();
  let synced = prev?.synced;
  let lists = prev?.lists;
  let boards = prev?.boards;
  try {
    const f = glFetch(deps);
    const read = await readGitlab(f, conn, conn.status.repos, space, deps.now());
    snap = read.snap;
    lists = read.lists;
    boards = read.per.map(p => ({ path: p.r.path, lists: p.lists }));
    // Driven by this board (hub/src/gitlabdriver.ts): open issues -> threads first, so each item links to its thread.
    let s = await deps.store.getSpace(space);
    // A connection saved before the space flag existed: the flag is set now (boardDriven reads it).
    if (s && !s.gitlab) { await deps.store.setSpaceGitlab(space, true); s = { ...s, gitlab: true }; }
    if (s && !s.archived && gitlabDriven(s)) {
      const links = await syncGitlab(deps, s, conn, read.per, prev?.synced ?? null);
      synced = start;
      snap = { ...snap, items: snap.items.map(i => { const t = i.kind === 'issue' && i.repo && i.number ? links.get(issueKey(i.repo, i.number)) : undefined; return t ? { ...i, thread: t } : i; }) };
    }
  }
  catch (e) {
    logError('gitlab_board_failed', { space, code: (e as any)?.code ?? (e as Error)?.message?.slice(0, 40) });
    snap = { ...(prev?.snap ?? { space, project: { title: conn.status.repos[0]?.path ?? 'GitLab', url: conn.status.repos[0]?.url ?? conn.base }, items: [], forge: 'gitlab' }), at: deps.now(), error: 'gitlab' };
  }
  // Conditional on the version read: a concurrent read that wrote first wins (same content anyway).
  const stored = await deps.store.putItem(space, KIND, { id: ID, version: (prev?.version ?? 0) + 1, snap, ...(synced ? { synced } : {}), ...(lists ? { lists } : {}), ...(boards ? { boards } : {}) } as StoredBoard, prev?.version ?? null);
  // The lists changed (or were read for the first time): the default flow's columns follow them (no flow saved only).
  if (stored && lists && JSON.stringify(lists) !== JSON.stringify(prev?.lists ?? null)) {
    const s = await deps.store.getSpace(space);
    if (s) await pushDefaultFlow(deps, s).catch(e => logError('flow_push_failed', { space, err: errOf(e) }));
  }
  return snap;
}

/** `glboard.read {space}`: a member opened the Board. Fresh enough = the stored snapshot to this connection only. */
async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(f.type === 'glboard.read', 'unknown_type');
  need(str(f.client_id, 64) && typeof f.space === 'string');
  const space = await memberSpace(deps, who, f.space);
  need(modOn(space, 'board'), 'module_off');
  need(!space.github, 'no_board'); // a GitHub Project is the space's board
  const cur = await gitlabSnapshot(deps, space.id);
  if (cur && !cur.error && deps.now() - cur.at < READ_EVERY_MS) return void await reply({ v: 2, type: 'event', event: 'github.updated', data: cur });
  const snap = await refreshGitlabBoard(deps, space.id);
  need(!!snap, 'no_board');
  const same = !!cur && JSON.stringify({ ...cur, at: 0 }) === JSON.stringify({ ...snap, at: 0 });
  if (same) await reply({ v: 2, type: 'event', event: 'github.updated', data: snap! });
  else await broadcast(deps, space.id, { v: 2, type: 'event', event: 'github.updated', data: snap! });
}

export const gitlabBoard: HubModule = { prefix: 'glboard', human };

/**
 * The 5-minute pass of the GitLab-driven spaces (hub/src/gitlabdriver.ts), run by the GitHub Lambda's schedule on the
 * team hub and by a timer on a standalone server: only spaces a human has open (like the GitHub poll). Broadcasts the
 * Board when it changed. Returns space -> outcome (logged).
 */
export async function pollGitlabSpaces(deps: Deps): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of await deps.store.listSpaces()) {
    if (s.archived || !gitlabDriven(s)) continue;
    out[s.id] = await pollGitlabSpace(deps, s.id).catch(e => { logError('gitlab_poll_failed', { space: s.id, err: errOf(e) }); return 'failed' });
  }
  return out;
}
/** One space now (switch to the board driver = the import, the job `glpoll`); `force`: even with nobody connected. */
export async function pollGitlabSpace(deps: Deps, space: string, force = false): Promise<string> {
  if (!force && !(await deps.store.listSubs(space)).some(x => x.kind === 'human')) return 'skipped';
  const cur = await gitlabSnapshot(deps, space);
  const snap = await refreshGitlabBoard(deps, space);
  if (!snap) return 'skipped';
  if (cur && JSON.stringify({ ...cur, at: 0 }) === JSON.stringify({ ...snap, at: 0 })) return snap.error ? 'failed' : 'same';
  await broadcast(deps, space, { v: 2, type: 'event', event: 'github.updated', data: snap });
  return snap.error ? 'failed' : 'updated';
}
