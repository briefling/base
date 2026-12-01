// Flow on a GitLab board, hub side (protocol/flowboard.ts; plan « Workflow des agents sur un board GitLab », step 1).
// The plugin's engine (hermes-plugin/briefling/flow/backends/gitlab.py) reads the board and writes on it through these
// frames; the hub calls GitLab with the space's token (hub/src/gitlab.ts), which never leaves it. Only an instance, for
// an agent it serves, staffed in the flow of a space driven by its GitLab board (gitlabdriver.ts `gitlabDriven`).
// Inline (Message Lambda on the team hub, the server on standalone): request / answer, the engine waits for it. No
// SQS job, so nothing is redelivered; the status note is an upsert, a comment the engine sends twice (a lost answer)
// shows twice, as with GitHub's `gh api`.
// Trigger (memory mwr680ui32b498e99194, no 5-minute GitLab poll on the team hub): the plugin's own flow timer reads
// the board through `board.read`; a write that moves an issue refreshes the space's Board and threads after the answer.
import { AGENT_MARK_RE, BOARD_REF_RE, BOARD_BODY_MAX, BOARD_ISSUES_MAX, BOARD_LABELS_MAX, BOARD_MRS_MAX, BOARD_NOTES_MAX, BOARD_NOTE_KEEP, BOARD_NOTE_TAIL, BOARD_OPS,
  BOARD_REPLY_MAX, ENGINE_LABELS, STATUS_MARK_RE, agentMark, type BoardItem, type BoardMr, type BoardNote } from '../../protocol/flowboard.ts';
import { AGENT_RE, SPACE_ID_RE, type HubFrame, type Principal } from '../../protocol/frames.ts';
import { GITLAB_PATH_RE } from '../../protocol/gitlab.ts';
import { visibleAgents } from '../../protocol/memory.ts';
import { Refused, need, str, type Deps, type Space } from './router.ts';
import { gitlabApi, glFetch, gitlabConn, type StoredGitlab } from './gitlab.ts';
import { gitlabDriven, gitlabTrust } from './gitlabdriver.ts';
import { labelsOf, pollGitlabSpace } from './gitlabboard.ts';
import { projectLabels } from './gitlabwrites.ts';
import { approvedBy } from './issuestart.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
type Fetch = typeof fetch;
/** Issue details read at once (two or three calls each). */
const PARALLEL = 8;
const MEMBER_PAGES = 5;
/** Notes searched for the agent's status note (100 each, oldest first). */
const STATUS_PAGES = 5;

/** A GitLab failure code thrown as the Error message: gitlab_token (401), gitlab_scope (403), gitlab_gone (404), gitlab_unreachable, gitlab. */
async function call(f: Fetch, conn: StoredGitlab, path: string, init?: { method?: string; body?: unknown }) {
  let r: Awaited<ReturnType<typeof gitlabApi>>;
  try { r = await gitlabApi(f, conn, path, init); } catch { throw new Error('gitlab_unreachable'); }
  if (!r.ok) throw new Error(r.status === 401 ? 'gitlab_token' : r.status === 403 ? 'gitlab_scope' : r.status === 404 ? 'gitlab_gone' : 'gitlab');
  return r.body;
}
const login = (u: any) => String(u?.username ?? '').toLowerCase();
const pidOf = (r: { id: number; path: string }) => r.id || encodeURIComponent(r.path);

/** `f` over `xs` with at most `n` in flight; results in order. */
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (k < xs.length) { const i = k++; out[i] = await f(xs[i]); } }));
  return out;
}

/** GitLab's merge status in the engine's words (flow/model.py PR.mergeable). */
export function mergeableOf(status: unknown): BoardMr['mergeable'] {
  if (status === 'mergeable') return 'MERGEABLE';
  if (status === 'conflict' || status === 'need_rebase' || status === 'cannot_be_merged') return 'CONFLICTING';
  return 'UNKNOWN';
}
/** The head pipeline in the engine's words: green, red, running; null = none (or not on the head). */
export function ciOf(pipeline: any, sha: string): BoardMr['ci'] {
  if (!pipeline || pipeline.sha !== sha) return null;
  const s = String(pipeline.status ?? '');
  if (s === 'success' || s === 'skipped' || s === 'manual') return 'SUCCESS';
  if (s === 'failed' || s === 'canceled') return 'FAILURE';
  return s ? 'PENDING' : null;
}
/** A long note keeps its head and its tail (the status marker is at the end). */
export function clip(body: string, keep = BOARD_NOTE_KEEP): string {
  const tail = Math.min(BOARD_NOTE_TAIL, keep);
  return body.length <= keep + tail ? body : `${body.slice(0, keep)}\n[…cut, read the item]\n${body.slice(-tail)}`;
}

/** The space's flow: driven by its GitLab board, the agent served by this instance and staffed in the latest version. */
async function gate(deps: Deps, who: Principal, f: any): Promise<{ space: Space; conn: StoredGitlab; ids: string[] }> {
  need(who.kind === 'instance', 'forbidden');
  need(str(f.client_id, 64) && typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && typeof f.agent === 'string' && AGENT_RE.test(f.agent));
  const inst = await deps.store.getInstance(who.id);
  need(!!inst && inst.spaces.includes(f.space) && inst.agents.includes(f.agent), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived && visibleAgents(space).includes(f.agent), 'forbidden');
  need(gitlabDriven(space!), 'not_board');
  const conn = await gitlabConn(deps, space!.id);
  need(!!conn, 'not_board');
  const v = await deps.store.getFlowVersion(space!.id, null);
  const team = v?.team.agents ?? [];
  need(team.some(a => a.name === f.agent && a.roles.length > 0), 'not_staffed');
  // Trusted machines: the space's agent identities, the team's, the token's user (the hub's own writes).
  const ids = [...(space!.identities ?? []), ...team.map(a => a.identity).filter(Boolean), conn!.status.user];
  return { space: space!, conn: conn!, ids };
}

/** `path#N` of a connected project -> the project and the issue number. */
function target(conn: StoredGitlab, ref: unknown): { repo: StoredGitlab['status']['repos'][number]; number: number } {
  const m = typeof ref === 'string' ? BOARD_REF_RE.exec(ref) : null;
  need(!!m && GITLAB_PATH_RE.test(m![1]), 'bad_frame');
  const repo = conn.status.repos.find(r => r.path.toLowerCase() === m![1].toLowerCase());
  need(!!repo, 'repo_not_attached');
  return { repo: repo!, number: Number(m![2]) };
}

/**
 * The open issues of the connected projects (or of one issue: `only`) as the engine reads them: column = first board
 * list label, notes (not system ones, the latest BOARD_NOTES_MAX), open MRs that close the issue with their merge
 * status and head pipeline, and who is trusted (Developer and up, the agent identities, the token's user).
 */
export async function readBoard(f: Fetch, conn: StoredGitlab, ids: string[], only?: { repo: StoredGitlab['status']['repos'][number]; number: number }): Promise<BoardItem[]> {
  const repos = only ? [only.repo] : conn.status.repos;
  const byId = new Map(conn.status.repos.map(r => [r.id, r]));
  const members = async (path: string) => {
    const r = conn.status.repos.find(x => x.path === path)!, m = new Map<string, number>();
    for (let page = 1; page <= MEMBER_PAGES; page++) {
      const xs = await call(f, conn, `/projects/${pidOf(r)}/members/all?per_page=100&page=${page}`);
      for (const x of Array.isArray(xs) ? xs : []) if (x?.state !== 'blocked') m.set(login(x), Math.max(m.get(login(x)) ?? 0, Number(x?.access_level) || 0));
      if (!Array.isArray(xs) || xs.length < 100) break;
    }
    return m;
  };
  const trust = gitlabTrust(members, ids);
  const per = await Promise.all(repos.map(async r => {
    const pid = pidOf(r);
    const [boards, issues] = await Promise.all([call(f, conn, `/projects/${pid}/boards`),
      only ? call(f, conn, `/projects/${pid}/issues/${only.number}`).then(x => [x])
        : call(f, conn, `/projects/${pid}/issues?state=opened&with_labels_details=true&per_page=${BOARD_ISSUES_MAX}&order_by=updated_at`)]);
    const board = (Array.isArray(boards) ? boards : []).slice().sort((a: any, b: any) => (a?.id ?? 0) - (b?.id ?? 0))[0];
    const lists = (Array.isArray(board?.lists) ? board.lists : []).slice().sort((a: any, b: any) => (a?.position ?? 0) - (b?.position ?? 0))
      .map((l: any) => l?.label?.name).filter((n: unknown): n is string => typeof n === 'string' && !!n);
    return (Array.isArray(issues) ? issues : []).filter((x: any) => x?.state === 'opened' && Number(x?.iid) > 0).map((x: any) => ({ r, pid, lists, x }));
  }));
  return pool(per.flat(), PARALLEL, async ({ r, pid, lists, x }) => {
    const iid = Number(x.iid);
    const [notes, closers] = await Promise.all([
      Number(x.user_notes_count) === 0 ? [] : call(f, conn, `/projects/${pid}/issues/${iid}/notes?sort=desc&order_by=created_at&per_page=${BOARD_NOTES_MAX}`),
      Number(x.merge_requests_count) === 0 ? [] : call(f, conn, `/projects/${pid}/issues/${iid}/closed_by?per_page=20`)]);
    const open = (Array.isArray(closers) ? closers : []).filter((m: any) => m?.state === 'opened' && byId.has(Number(m.project_id)) && Number(m.iid) > 0).slice(0, BOARD_MRS_MAX);
    const mrs: BoardMr[] = await Promise.all(open.map(async (m: any) => {
      const p = byId.get(Number(m.project_id))!;
      const d = await call(f, conn, `/projects/${pidOf(p)}/merge_requests/${Number(m.iid)}`);
      const sha = String(d?.sha ?? '');
      return { number: Number(m.iid), url: String(d?.web_url ?? m.web_url ?? ''), head: sha, mergeable: mergeableOf(d?.detailed_merge_status ?? d?.merge_status),
        ci: ciOf(d?.head_pipeline, sha), author: login(d?.author ?? m.author), trusted: await trust.trusted(p.path, login(d?.author ?? m.author), ''), created: String(d?.created_at ?? '') };
    }));
    const ns: BoardNote[] = await Promise.all((Array.isArray(notes) ? notes : []).filter((n: any) => n && n.system !== true && typeof n.id === 'number')
      .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)))
      .map(async (n: any) => ({ id: n.id, author: login(n.author), trusted: await trust.trusted(r.path, login(n.author), ''), body: String(n.body ?? ''), created: String(n.created_at ?? '') })));
    const ls = labelsOf(x.labels).map(l => l.name);
    const column = lists.find((l: string) => ls.includes(l)) ?? null;
    return { repo: r.path, number: iid, title: String(x.title ?? '').slice(0, 300), url: String(x.web_url ?? ''), column, labels: ls.filter(l => l !== column),
      author: login(x.author), trusted: await trust.trusted(r.path, login(x.author), ''), created: String(x.created_at ?? ''), notes: ns, mrs,
      // The human's approval of the card that created it (hub/src/issuestart.ts): only on an issue the token's user wrote.
      ...(login(x.author) === conn.status.user.toLowerCase() && approvedBy(x.description) ? { approved: approvedBy(x.description) } : {}) };
  });
}

/** Note bodies cut, then older notes dropped, until the reply fits the frame limit; null when even the last tier does not.
 *  The status notes are kept whole (the engine reads its marker) and never dropped. */
export function fit(items: BoardItem[]): BoardItem[] | null {
  for (const [keep, last] of [[BOARD_NOTE_KEEP, BOARD_NOTES_MAX], [800, BOARD_NOTES_MAX], [300, 10], [150, 3]]) {
    const out = items.map(i => ({ ...i, notes: i.notes.filter((n, k) => k >= i.notes.length - last || STATUS_MARK_RE.test(n.body))
      .map(n => ({ ...n, body: STATUS_MARK_RE.test(n.body) && n.body.length <= BOARD_NOTE_KEEP ? n.body : clip(n.body, keep) })) }));
    if (JSON.stringify(out).length <= BOARD_REPLY_MAX) return out;
  }
  return null;
}

const FAIL = new Set(['gitlab_token', 'gitlab_scope', 'gitlab_gone', 'gitlab_unreachable']);
const fail = (e: unknown) => { const m = (e as Error)?.message ?? ''; return FAIL.has(m) ? m : 'gitlab' };

/** `board.read`: the board (or one issue) for the engine. */
export async function boardRead(deps: Deps, who: Principal, f: any, reply: Reply) {
  const { conn, ids } = await gate(deps, who, f);
  const only = f.ref === undefined ? undefined : target(conn, f.ref);
  let items: BoardItem[];
  try { items = await readBoard(glFetch(deps), conn, ids, only); }
  catch (e) { need(false, fail(e)); return; }
  const out = fit(items);
  need(!!out, 'too_big');
  await reply({ v: 2, type: 'board.items', client_id: f.client_id, space: f.space, me: conn.status.user.toLowerCase(), items: out! });
}

/** The body an agent writes: bounded, its own marker (added when missing), never another agent's nor a status marker outside `status`. */
export function agentBody(body: unknown, agent: string, status: boolean): string {
  need(typeof body === 'string' && body.trim().length > 0 && body.length <= BOARD_BODY_MAX, 'bad_body');
  const b = (body as string).trimEnd();
  need([...b.matchAll(AGENT_MARK_RE)].every(m => m[1] === agent), 'bad_body');
  const st = STATUS_MARK_RE.exec(b);
  need(status ? !!st && st[1] === agent : !st, 'bad_body');
  return b.includes(agentMark(agent)) ? b : `${b}\n\n${agentMark(agent)}`;
}

const labelList = (x: unknown) => Array.isArray(x) && x.length <= BOARD_LABELS_MAX && x.every(l => typeof l === 'string' && l.length > 0 && l.length <= 255 && !/[,\u0000-\u001f]/.test(l));

/** `board.write`: one write of the engine on an issue, made with the space's token. */
export async function boardWrite(deps: Deps, who: Principal, f: any, reply: Reply) {
  const { space, conn } = await gate(deps, who, f);
  need((BOARD_OPS as readonly string[]).includes(f.op));
  const { repo, number } = target(conn, f.ref);
  const fx = glFetch(deps);
  const pid = pidOf(repo);
  const agent: string = f.agent;
  let moved = false;
  try {
    if (f.op === 'move' || f.op === 'labels') {
      const { lists, labels } = await projectLabels(fx, conn, repo.path);
      const body: Record<string, string> = {};
      if (f.op === 'move') {
        need(typeof f.column === 'string', 'bad_frame');
        const col = lists.find(l => l.toLowerCase() === f.column.toLowerCase());
        need(!!col, 'bad_column');
        body.add_labels = col!;
        const others = lists.filter(l => l !== col);
        if (others.length) body.remove_labels = others.join(',');
      } else {
        need(labelList(f.add ?? []) && labelList(f.remove ?? []) && (f.add?.length || f.remove?.length), 'bad_frame');
        const add: string[] = f.add ?? [], remove: string[] = f.remove ?? [];
        const isList = (l: string) => lists.some(x => x.toLowerCase() === l.toLowerCase());
        // A column goes through `move` (one update for all the list labels).
        need(![...add, ...remove].some(isList), 'bad_label');
        // GitLab creates a label it does not know: only the project's (and its groups'), the engine's flags, or the
        // label naming this agent that the engine puts on an item it takes (`dev:kevin`, the flow's template).
        const mine = new RegExp(`^[^:\\s,]{1,60}::?${agent}$`);
        const known = (l: string) => labels.find(x => x.name.toLowerCase() === l.toLowerCase())?.name
          ?? ((ENGINE_LABELS as readonly string[]).includes(l) || mine.test(l) ? l : null);
        need(add.every(l => known(l) !== null), 'bad_label');
        if (add.length) body.add_labels = add.map(l => known(l)!).join(',');
        if (remove.length) body.remove_labels = remove.map(l => labels.find(x => x.name.toLowerCase() === l.toLowerCase())?.name ?? l).join(',');
      }
      await call(fx, conn, `/projects/${pid}/issues/${number}`, { method: 'PUT', body });
      moved = true;
    } else if (f.op === 'comment') {
      const body = agentBody(f.body, agent, false);
      await call(fx, conn, `/projects/${pid}/issues/${number}/notes`, { method: 'POST', body: { body } });
    } else {
      const body = agentBody(f.body, agent, true);
      // The agent's status note: written by the token's user, carrying this agent's status marker; edited in place.
      const me = conn.status.user.toLowerCase();
      let mine: number | null = null;
      for (let page = 1; page <= STATUS_PAGES && mine === null; page++) {
        const xs = await call(fx, conn, `/projects/${pid}/issues/${number}/notes?sort=asc&order_by=created_at&per_page=100&page=${page}`);
        const hit = (Array.isArray(xs) ? xs : []).find((n: any) => n?.system !== true && login(n.author) === me && STATUS_MARK_RE.exec(String(n.body ?? ''))?.[1] === agent);
        if (hit) mine = Number(hit.id);
        if (!Array.isArray(xs) || xs.length < 100) break;
      }
      if (mine) await call(fx, conn, `/projects/${pid}/issues/${number}/notes/${mine}`, { method: 'PUT', body: { body } });
      else await call(fx, conn, `/projects/${pid}/issues/${number}/notes`, { method: 'POST', body: { body } });
    }
  } catch (e) {
    if (e instanceof Refused) throw e;
    console.error('flow_board_write_failed', JSON.stringify({ space: space.id, agent, op: f.op, code: fail(e) }));
    need(false, fail(e));
  }
  console.log('flow_board_write', JSON.stringify({ space: space.id, agent, op: f.op, issue: `${repo.path}#${number}` }));
  await reply({ v: 2, type: 'board.written', client_id: f.client_id, space: f.space, ref: `${repo.path}#${number}`, op: f.op });
  // The threads and the Board follow a column or label change now rather than at the next read (best effort).
  if (moved) await pollGitlabSpace(deps, space.id, true).catch(e => console.error('gitlab_poll_failed', space.id, (e as Error)?.message?.slice(0, 200)));
}
