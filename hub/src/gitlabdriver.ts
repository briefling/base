// External board driver on GitLab (GitLab boards plan, step 4; docs/design-external-board.md for the GitHub one). A
// space connected to GitLab (hub/src/gitlab.ts) whose admin picks the « External board » driver is driven by its GitLab
// board: one open issue of a connected project = one thread `project#N`, created when its author is trusted; GitLab
// content (description, notes, related MRs) copied as read-only cards; closed / reopened, column (the board list label
// it carries) and labels followed. Same sync as GitHub (hub/src/board.ts `syncBoard`): only the reads differ.
// Trust: a project member with the Developer role or more (access level >= 30, `members/all`: inherited members too),
// an agent identity of the space (GitLab usernames, Settings), or the token's own user (the hub's future writes).
// Everything else is outside content, held as on GitHub until a member's note is more recent (vetting).
// When: with the Board read (hub/src/gitlabboard.ts `refreshGitlabBoard`): a member opening the Board, the 5-minute
// pass (GitHub Lambda schedule on the team hub, a timer on a standalone server) for the spaces a human has open, and
// the switch to this driver (job `glpoll`, the import). Read-only on GitLab in this step.
import type { Space } from './router.ts';
import { boardDriven, type Deps } from './router.ts';
import { gitlabApi, glFetch, type StoredGitlab } from './gitlab.ts';
import { syncBoard, DETAIL_MAX, type Trust } from './board.ts';
import type { BoardIssue, GhPost, IssueDetail } from './forge.ts';
import { labelsOf, type GitlabProjectRead } from './gitlabboard.ts';

/** GitLab's Developer role: the level from which an author is a member (Reporter and Guest are outsiders). */
export const MEMBER_LEVEL = 30;
/** Notes of an issue read per detail (one page, newest first): the cards keep the latest COMMENTS_MAX. */
const NOTES_PAGE = 100;
const COMMENTS_MAX = 30;
/** Detail reads in flight at once (two calls each). */
const PARALLEL = 6;
/** Closed issues are read back to the last sync minus this margin (clocks, a sync that ran during a change). */
const CLOSED_MARGIN_MS = 10 * 60_000;
const MEMBER_PAGES = 5;

/** The space is driven by its GitLab board: board driver, connected to GitLab, no GitHub Project (it keeps priority). */
export const gitlabDriven = (s: Space) => boardDriven(s) && !s.github && !!s.gitlab;

const pid = (r: { id: number; path: string }) => r.id || encodeURIComponent(r.path);
const state = (x: unknown) => x === 'opened' ? 'OPEN' as const : 'CLOSED' as const;
const mrState = (x: unknown) => x === 'merged' ? 'MERGED' : x === 'opened' ? 'OPEN' : 'CLOSED';
const login = (u: any) => String(u?.username ?? '');

/**
 * A GitLab issue as the board sync needs it. `column` = the first board list label it carries (board order), left out
 * of `labels` like on the Board. `prs` = the count of related MRs: a new one re-reads the detail (a merge that does not
 * touch the issue shows at its next change).
 */
export function boardIssue(path: string, lists: string[], x: any): BoardIssue {
  const ls = labelsOf(x?.labels);
  const column = lists.find(l => ls.some(y => y.name === l)) ?? null;
  const rest = ls.filter(l => l.name !== column);
  return { node: `gl:${path}#${x.iid}`, repo: path, number: Number(x.iid), url: String(x.web_url ?? ''), title: String(x.title ?? '').slice(0, 300),
    state: state(x.state), column, author: login(x.author), assoc: '', labels: rest.map(l => l.name),
    ...(rest.length ? { labelColors: rest.map(l => l.color) } : {}), updatedAt: String(x.updated_at ?? ''), prs: [String(Number(x.merge_requests_count) || 0)] };
}

/** Description, notes and related MRs of one issue -> IssueDetail. System notes are not cards; « changed the
 *  description » gives the edit time (GitLab's REST has no last edit date). Pure: the tests feed it GitLab's JSON. */
export function issueDetail(i: BoardIssue, raw: any, notes: any[], mrs: any[]): IssueDetail {
  const all = Array.isArray(notes) ? notes : [];
  const edits = all.filter(n => n?.system === true && /^changed the description/.test(String(n.body ?? ''))).map(n => String(n.created_at ?? ''));
  const createdAt = String(raw?.created_at ?? '');
  const editedAt = edits.reduce((a, x) => x > a ? x : a, createdAt);
  const comments: GhPost[] = all.filter(n => n && n.system !== true && typeof n.id === 'number')
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(-COMMENTS_MAX)
    .map(n => ({ id: n.id, login: login(n.author), assoc: '', body: String(n.body ?? ''), url: i.url ? `${i.url}#note_${n.id}` : '',
      createdAt: String(n.created_at ?? ''), updatedAt: String(n.updated_at ?? n.created_at ?? '') }));
  const prs: GhPost[] = (Array.isArray(mrs) ? mrs : []).filter(m => m && typeof m.id === 'number')
    .map(m => ({ id: m.id, login: login(m.author), assoc: '', body: '', url: String(m.web_url ?? ''), createdAt: String(m.created_at ?? ''),
      updatedAt: String(m.updated_at ?? m.created_at ?? ''), title: String(m.title ?? '').slice(0, 300), state: mrState(m.state) }));
  return { node: i.node, body: String(raw?.description ?? ''), url: i.url, createdAt, editedAt, comments, prs };
}

/** Trust on GitLab: Developer or more in the issue's project, an agent identity, or the token's user. Members read once per project per sync. */
export function gitlabTrust(levels: (path: string) => Promise<Map<string, number>>, identities: string[]): Trust {
  const ids = new Set(identities.map(x => x.toLowerCase()).filter(Boolean));
  const cache = new Map<string, Promise<Map<string, number>>>();
  return {
    ids,
    async trusted(repo: string, who: string) {
      const l = who.toLowerCase();
      if (!l) return false; // deleted account (GitLab's ghost user has a name, but no level)
      if (ids.has(l)) return true;
      if (!cache.has(repo)) cache.set(repo, levels(repo).catch(() => new Map()));
      return ((await cache.get(repo)!).get(l) ?? 0) >= MEMBER_LEVEL;
    },
  };
}

/** `f` over `xs` with at most `n` in flight; results in order. */
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (k < xs.length) { const i = k++; out[i] = await f(xs[i]); } }));
  return out;
}

/**
 * Syncs the open issues read with the Board (and the issues closed since the last sync) with their threads.
 * `since`: the last sync's start (null = first: closed issues never get a thread, nothing to read). Returns issue key ->
 * thread id. Throws gitlab_* when GitLab fails on the list reads (the caller keeps the last snapshot); a failed detail
 * only skips that issue until the next pass.
 */
export async function syncGitlab(deps: Deps, space: Space, conn: StoredGitlab, per: GitlabProjectRead[], since: number | null): Promise<Map<string, string>> {
  const f = glFetch(deps);
  const get = async (p: string) => {
    const r = await gitlabApi(f, conn, p);
    if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'gitlab_token' : 'gitlab_repo'), { code: r.status === 401 ? 'gitlab_token' : 'gitlab_repo' });
    return r.body;
  };
  const byPath = new Map(per.map(p => [p.r.path, p]));
  const closed = since === null ? [] : await Promise.all(per.map(async p => {
    const after = new Date(since - CLOSED_MARGIN_MS).toISOString();
    const xs = await get(`/projects/${pid(p.r)}/issues?state=closed&updated_after=${encodeURIComponent(after)}&with_labels_details=true&per_page=100&order_by=updated_at`);
    return (Array.isArray(xs) ? xs : []).map(x => boardIssue(p.r.path, p.lists, x));
  }));
  const issues = [...per.flatMap(p => p.issues.filter(x => x?.state === 'opened').map(x => boardIssue(p.r.path, p.lists, x))), ...closed.flat()];
  const raw = new Map<string, any>(per.flatMap(p => p.issues.map(x => [`gl:${p.r.path}#${x.iid}`, x] as [string, any])));
  const members = async (path: string) => {
    const r = byPath.get(path)!.r, m = new Map<string, number>();
    for (let page = 1; page <= MEMBER_PAGES; page++) {
      const xs = await get(`/projects/${pid(r)}/members/all?per_page=100&page=${page}`);
      for (const x of Array.isArray(xs) ? xs : []) if (x?.state !== 'blocked') m.set(login(x).toLowerCase(), Math.max(m.get(login(x).toLowerCase()) ?? 0, Number(x?.access_level) || 0));
      if (!Array.isArray(xs) || xs.length < 100) break;
    }
    return m;
  };
  const details = async (want: BoardIssue[]) => (await pool(want.slice(0, DETAIL_MAX), PARALLEL, async i => {
    const r = byPath.get(i.repo)?.r;
    if (!r) return null;
    try {
      const [one, notes, mrs] = await Promise.all([raw.get(i.node) ?? get(`/projects/${pid(r)}/issues/${i.number}`),
        get(`/projects/${pid(r)}/issues/${i.number}/notes?sort=desc&order_by=created_at&per_page=${NOTES_PAGE}`),
        get(`/projects/${pid(r)}/issues/${i.number}/related_merge_requests?per_page=50`)]);
      return issueDetail(i, one, notes, mrs);
    } catch (e) { console.error('gitlab_detail_failed', JSON.stringify({ space: space.id, issue: `${i.repo}#${i.number}`, code: (e as any)?.code ?? 'error' })); return null; }
  })).filter((d): d is IssueDetail => !!d);
  return syncBoard(deps, space, issues, { allowed: r => byPath.has(r), details, forge: 'gitlab',
    trust: gitlabTrust(members, [...(space.identities ?? []), conn.status.user]) });
}
