// Merge button on a GitLab board (GitLab boards plan, step 6; the GitHub one is githubJobs.ts `mergeInfo` / `mergePr`).
// In an issue thread of a space driven by its GitLab board, issue OPEN in the merge column: the hub reads, with the
// space's token, the merge requests that close the issue on merge (« Closes #N », GitLab's `closed_by`), keeps the open
// ones of the connected projects and, when there is exactly one, the MR itself. The merge is made by the hub on a
// trusted human's click, never by an agent: squash (unless the project forbids it), pinned to the head `sha` shown
// (GitLab answers 409 when the source branch moved), then the source branch deleted (same project only, never the
// default branch). A system line names the human (GitLab only shows the token's user).
// Jobs `glmergeinfo` / `glmerge`: queued to the GitHub Lambda on the team hub, inline on a standalone server
// (gitlabwrites.ts `runGitlab`). Idempotent: the line's id is the job's, a redelivery stops on it; never retried.
import type { MergeBlock, MergeInfo, Message } from '../../protocol/frames.ts';
import { broadcast, mergeTarget, type Deps, type GithubJob } from './router.ts';
import { gitlabApi, glFetch, gitlabConn, type StoredGitlab } from './gitlab.ts';
import { pollGitlabSpace } from './gitlabboard.ts';
import { logEvent } from './details.ts';
import { wakeFlow } from './flowhub.ts';
import { logError, errOf } from './log.ts';

export type GitlabMergeJob = Extract<GithubJob, { kind: 'glmergeinfo' | 'glmerge' }>;
type Fetch = typeof fetch;
const UNKNOWN_RETRY_MS = 2000;
/** GitLab closes the issue (« Closes #N ») a few seconds after the merge, in a background job. */
const AFTER_MERGE_POLL_MS = [4000, 8000];
export const GL_MOVED = 'gl_moved', GL_REFUSED = 'gl_refused';

/** What a merge needs of one MR (GitLab REST `merge_requests/:iid` and its project). */
export interface GitlabMr { repo: string; pid: number | string; iid: number; title: string; url: string; state: string; draft: boolean;
  status: string; sha: string; source: string; sameProject: boolean; target: string; defaultBranch: string; pipeline: string | null; squash: boolean }

/** Pipelines that let a merge go: green, or nothing left to run. */
const PIPE_OK = new Set(['success', 'skipped', 'manual']);
/** GitLab's `detailed_merge_status` -> why it cannot be merged now (null = mergeable), in the GitHub vocabulary. */
const STATUS: Record<string, MergeBlock | null> = {
  mergeable: null, checking: 'unknown', unchecked: 'unknown', preparing: 'unknown', approvals_syncing: 'unknown',
  ci_must_pass: 'checks', ci_still_running: 'checks', conflict: 'conflict', draft_status: 'draft', need_rebase: 'behind', not_open: 'closed',
};
/** Pure: the tests feed it GitLab's fields. Anything else GitLab lists (approvals, discussions, policies…) = blocked. */
export function glMergeBlock(m: Pick<GitlabMr, 'state' | 'draft' | 'status' | 'target' | 'defaultBranch' | 'pipeline'>): MergeBlock | null {
  if (m.state === 'merged') return 'merged';
  if (m.state !== 'opened') return 'closed';
  if (m.draft) return 'draft';
  if (m.target !== m.defaultBranch) return 'base';
  const b = m.status in STATUS ? STATUS[m.status] : 'blocked';
  if (b) return b;
  // Like GitHub (`unstable`): a pipeline that is not green blocks, even when the project lets it merge.
  return m.pipeline && !PIPE_OK.has(m.pipeline) ? 'checks' : null;
}

/** A failure code thrown as the Error message: gitlab_token (401), gitlab_scope (403), gitlab_gone (404), gitlab (else). */
async function call(f: Fetch, conn: StoredGitlab, path: string, init?: { method?: string; body?: unknown }) {
  let r: Awaited<ReturnType<typeof gitlabApi>>;
  try { r = await gitlabApi(f, conn, path, init); } catch { throw new Error('gitlab_unreachable'); }
  if (!r.ok) throw new Error(r.status === 401 ? 'gitlab_token' : r.status === 403 ? 'gitlab_scope' : r.status === 404 ? 'gitlab_gone'
    : r.status === 409 ? GL_MOVED : r.status === 405 || r.status === 406 || r.status === 422 ? GL_REFUSED : 'gitlab');
  return r.body;
}

async function readMr(f: Fetch, conn: StoredGitlab, repo: { path: string; id: number }, iid: number): Promise<GitlabMr> {
  const pid = repo.id || encodeURIComponent(repo.path);
  const [x, p] = await Promise.all([call(f, conn, `/projects/${pid}/merge_requests/${iid}`), call(f, conn, `/projects/${pid}`)]);
  const url = typeof x?.web_url === 'string' && x.web_url.startsWith(`${conn.base}/`) ? x.web_url : `${conn.base}/${repo.path}/-/merge_requests/${iid}`;
  return { repo: repo.path, pid, iid, title: String(x?.title ?? '').slice(0, 300), url, state: String(x?.state ?? ''), draft: x?.draft === true || x?.work_in_progress === true,
    status: String(x?.detailed_merge_status ?? x?.merge_status ?? ''), sha: String(x?.sha ?? ''), source: String(x?.source_branch ?? ''),
    sameProject: Number(x?.source_project_id) === Number(x?.target_project_id), target: String(x?.target_branch ?? ''), defaultBranch: String(p?.default_branch ?? ''),
    pipeline: x?.head_pipeline && x.head_pipeline.sha === x.sha ? String(x.head_pipeline.status ?? '') : null, squash: p?.squash_option !== 'never' };
}

/** Fresh read of what the button shows: the open MRs that close the issue, in the connected projects; exactly one = the MR. */
export async function readGitlabMerge(f: Fetch, conn: StoredGitlab, issue: { repo: string; number: number }, sleep: (ms: number) => Promise<void>): Promise<{ info: MergeInfo; mr?: GitlabMr }> {
  const repo = conn.status.repos.find(r => r.path === issue.repo);
  if (!repo) throw new Error('gitlab_gone');
  const byId = new Map(conn.status.repos.map(r => [r.id, r]));
  const xs = await call(f, conn, `/projects/${repo.id || encodeURIComponent(repo.path)}/issues/${issue.number}/closed_by?per_page=50`);
  const open = (Array.isArray(xs) ? xs : []).filter((m: any) => m?.state === 'opened' && byId.has(Number(m.project_id)) && Number(m.iid) > 0);
  if (open.length !== 1) return { info: { pr: null, prs: open.length, blocked: null } };
  const target = byId.get(Number(open[0].project_id))!;
  let mr = await readMr(f, conn, target, Number(open[0].iid));
  if (glMergeBlock(mr) === 'unknown') { await sleep(UNKNOWN_RETRY_MS); mr = await readMr(f, conn, target, mr.iid); }
  return { mr, info: { pr: { repo: mr.repo, number: mr.iid, title: mr.title, url: mr.url, sha: mr.sha }, prs: 1, blocked: glMergeBlock(mr) } };
}

const sleepOf = (deps: Deps) => (deps as any).sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
const fetchOf = (deps: Deps): Fetch => glFetch(deps);
/** Error code to the clicking connection (the client's err_* keys). */
const errCode = (m: string) => m === 'gitlab_token' || m === 'gitlab_scope' ? m : 'gitlab_unreachable';

/** `merge.get` on a GitLab issue: what the Merge button shows, sent to the connection that asked. */
export async function gitlabMergeInfo(deps: Deps, job: Extract<GitlabMergeJob, { kind: 'glmergeinfo' }>): Promise<'done' | 'failed'> {
  const fail = async (code: string) => { await deps.sender.send(job.conn, { v: 2, type: 'error', code, ref: job.client_id }); return 'failed' as const; };
  const t = await mergeTarget(deps, job.thread, job.by);
  if (typeof t === 'string') return fail(t);
  const conn = await gitlabConn(deps, t.space.id);
  if (!conn) return fail('no_issue');
  try {
    const { info } = await readGitlabMerge(fetchOf(deps), conn, t.thread.issue!, sleepOf(deps));
    await deps.sender.send(job.conn, { v: 2, type: 'merge', client_id: job.client_id, thread: job.thread, merge: info });
    return 'done';
  } catch (e) {
    const m = (e as Error)?.message ?? '';
    console.error('gitlab_mergeinfo_failed', job.thread, m.slice(0, 200));
    return fail(errCode(m));
  }
}

const BLOCK_TEXT: Record<MergeBlock, string> = {
  conflict: 'it conflicts with the target branch (back to the dev for a rebase)', checks: 'its pipeline is not green (failed or still running)',
  blocked: 'GitLab blocks it (approvals, open threads or a project rule)', behind: 'GitLab wants it rebased on the target branch first',
  draft: 'it is a draft', base: 'it does not target the default branch', unknown: 'GitLab has not checked whether it can be merged yet, try again in a moment',
  merged: 'it is already merged', closed: 'it is closed',
};
const FAIL_TEXT: Record<string, string> = {
  gitlab_token: 'GitLab refused the space\'s token (revoked or expired: a space admin replaces it in Settings › Work › GitLab)',
  gitlab_scope: 'the space\'s GitLab token may not merge here (it needs the api scope and a role allowed to merge into the target branch)',
  gitlab_gone: 'GitLab no longer finds the merge request', gitlab_unreachable: 'GitLab did not answer',
};

/**
 * Merges the MR the human saw, at the head `sha` shown, then deletes its source branch. Everything is read again
 * first (gate, the issue's only open closing MR, its state, its head). Never thrown on GitLab errors, never retried.
 */
export async function gitlabMerge(deps: Deps, job: Extract<GitlabMergeJob, { kind: 'glmerge' }>): Promise<'done' | 'refused' | 'failed' | 'duplicate'> {
  const t0 = await deps.store.getThread(job.thread);
  if (!t0) return 'failed';
  if (await deps.store.getMessage(t0.id, job.id)) return 'duplicate';
  const ref = `${job.repo}!${job.number}`;
  const line = async (text: string) => {
    const msg: Message = { id: job.id, thread: t0.id, author: { kind: 'system', id: 'briefling' }, type: 'text', text, at: deps.now() };
    const r = await deps.store.upsertMessage(msg);
    if (r) await broadcast(deps, t0.space, { v: 2, type: 'event', event: 'message.created', data: r.message });
  };
  const show = (merge: MergeInfo) => deps.sender.send(job.conn, { v: 2, type: 'merge', client_id: job.client_id, thread: t0.id, merge }).catch(() => false);
  const tell = (code: string) => deps.sender.send(job.conn, { v: 2, type: 'error', code, ref: job.client_id }).catch(() => false);
  const refuse = async (why: string, info?: MergeInfo) => { await line(`Merging ${ref} was refused: ${why}.`); if (info) await show(info); return 'refused' as const; };
  const failed = async (m: string) => {
    console.error('gitlab_merge_failed', job.thread, m.slice(0, 200));
    await line(`Merging ${ref} failed: ${FAIL_TEXT[m] ?? 'GitLab error'}. Not retried: try again from the thread.`);
    await tell(errCode(m));
    return 'failed' as const;
  };
  const t = await mergeTarget(deps, job.thread, job.by);
  if (typeof t === 'string') { await tell(t); return refuse(t === 'not_to_merge' ? 'the issue is no longer in « To merge »' : `not allowed (${t})`); }
  const { space } = t;
  const conn = await gitlabConn(deps, space.id);
  if (!conn) { await tell('no_issue'); return refuse('the space is no longer connected to GitLab'); }
  const f = fetchOf(deps), name = space.names?.[job.by] ?? 'Member';
  let read: Awaited<ReturnType<typeof readGitlabMerge>>;
  try { read = await readGitlabMerge(f, conn, t.thread.issue!, sleepOf(deps)); } catch (e) { return failed((e as Error)?.message ?? ''); }
  const { info, mr } = read;
  if (!info.pr || !mr || mr.repo !== job.repo || mr.iid !== job.number) return refuse('it is no longer the only open merge request closing the issue', info);
  if (info.blocked) return refuse(BLOCK_TEXT[info.blocked], info);
  const moved = (now: string) => refuse(`a commit was pushed after you looked (head now \`${now.slice(0, 7)}\`). Check it, then merge again`, info);
  if (mr.sha !== job.sha) return moved(mr.sha);
  let merged: any;
  try {
    merged = await call(f, conn, `/projects/${mr.pid}/merge_requests/${mr.iid}/merge`, { method: 'PUT',
      body: { sha: job.sha, squash: mr.squash, ...(mr.squash ? { squash_commit_message: `${mr.title} (!${mr.iid})` } : {}), should_remove_source_branch: false } });
  } catch (e) {
    const m = (e as Error)?.message ?? '';
    if (m === GL_MOVED) return moved((await readMr(f, conn, conn.status.repos.find(r => r.path === mr.repo)!, mr.iid).catch(() => mr)).sha);
    if (m === GL_REFUSED) return refuse('GitLab refused it (not mergeable now)', info);
    // The merge API answers 401 to a token without the right to merge into that branch (protected branch, Developer
    // token): the same token just read the MR, so it is a permission, not a revoked token.
    return failed(m === 'gitlab_token' ? 'gitlab_scope' : m);
  }
  if (merged?.state !== 'merged') return refuse('GitLab did not merge it (it may be waiting for its pipeline)', info);
  // Source branch: only a branch of the same project, never its default branch (a fork's branch is not ours to delete).
  let branch = '';
  if (mr.sameProject && mr.source && mr.source !== mr.defaultBranch) {
    try {
      const r = await gitlabApi(f, conn, `/projects/${mr.pid}/repository/branches/${encodeURIComponent(mr.source)}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(String(r.status));
      branch = ` and deleted the branch \`${mr.source}\``;
    } catch (e) { console.error('gitlab_branch_delete_failed', job.thread, (e as Error)?.message?.slice(0, 200)); branch = `; the branch \`${mr.source}\` could not be deleted (GitLab error)`; }
  }
  await line(`${name} merged ${ref} (${mr.squash ? 'squash' : 'merge commit'}, \`${job.sha.slice(0, 7)}\`)${branch}.`);
  await logEvent(deps, t0, { at: deps.now(), kind: 'merge', by: job.by, repo: job.repo, number: job.number, sha: job.sha });
  await show({ ...info, blocked: 'merged' });
  // GitLab closes the issue in the background: read the board again so the thread leaves « To merge » now.
  for (const ms of AFTER_MERGE_POLL_MS) {
    await sleepOf(deps)(ms);
    try { await pollGitlabSpace(deps, space.id, true); } catch (e) { logError('gitlab_poll_failed', { space: space.id, err: errOf(e) }); break; }
    if ((await deps.store.getThread(t0.id))?.board?.state === 'CLOSED') break;
  }
  await wakeFlow(deps, space);
  return 'done';
}
