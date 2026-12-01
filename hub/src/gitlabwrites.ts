// Writes on the GitLab board of a space (GitLab boards plan, step 5; the reads are hub/src/gitlabboard.ts and
// hub/src/gitlabdriver.ts). Made by the hub with the space's token (hub/src/gitlab.ts), never by an agent, on the click of
// a trusted human, who is named in the thread (GitLab only shows the token's user):
//   - labels of an issue thread: « + Label » / × (`action` kind `label`, same frames as GitHub);
//   - its column: the board lists are labels (often scoped `status::x`). Moving = adding the target list's label and
//     removing every other list label in ONE update (`add_labels` + `remove_labels`): GitLab Free does not make scoped
//     labels exclusive, and two list labels would put the issue in two columns;
//   - the picker (`labels.get`): the project's labels, its board lists apart (`columns`);
//   - the issue of an approved « Create this issue? » card (`propose_issue`): created in the project without a label, so
//     it shows in the board's « Open » list (a GitLab board lists every open issue of its project: nothing to add).
// Jobs: queued to the GitHub Lambda on the team hub (`gllabel`, `gllabels`, `glnewissue`: no GitHub App involved), run
// inline on a standalone server (no queue). Idempotent like the GitHub ones (SQS delivers at least once): a label job's
// system line has the job's id (a redelivery stops on it), the card is claimed (`rev`) before GitLab is written and the
// issue number recorded as soon as GitLab answers. Never thrown after the claim: failures are a visible line or the card.
import type { Message, NewIssue, RepoLabel } from '../../protocol/frames.ts';
import { broadcast, labelTarget, mutateThread, publicThread, sameLabel, type Deps, type GithubJob, type Space, type StoredThread } from './router.ts';
import { gitlabApi, glFetch, gitlabConn, type StoredGitlab } from './gitlab.ts';
import { gitlabDriven } from './gitlabdriver.ts';
import { labelsOf, pollGitlabSpace } from './gitlabboard.ts';
import { createdBodyCard, issueKey, ownerOf } from './board.ts';
import { publishable } from './forge.ts';
import { wakeFlow } from './flowhub.ts';
import { gitlabMerge, gitlabMergeInfo } from './gitlabmerge.ts';
import { assignGitlab } from './glassign.ts';
import { approvedMark, issueStart, roleLabel, startNote } from './issuestart.ts';
import { logError, errOf } from './log.ts';

export type GitlabJob = Extract<GithubJob, { kind: 'gllabel' | 'gllabels' | 'glnewissue' | 'glmergeinfo' | 'glmerge' | 'glassign' }>;
/** Labels of a project read for the picker and the checks (one page). */
const LABELS_MAX = 100;
type Fetch = typeof fetch;
export const fetchOf = (deps: Deps): Fetch => glFetch(deps);

/** The connected projects of a space (paths): where issues may be created, labelled, bound to threads. */
export const gitlabRepos = async (deps: Pick<Deps, 'store'>, space: string): Promise<string[]> => (await gitlabConn(deps, space))?.status.repos.map(r => r.path) ?? [];
/** The repos of a board-driven space: its GitLab projects when its GitLab board drives it, otherwise the attached ones. */
export async function boardRepos(deps: Pick<Deps, 'store'>, space: Space, attached: string[]): Promise<string[]> {
  return gitlabDriven(space) ? gitlabRepos(deps, space.id) : attached;
}

/** A GitLab failure code (thrown as the Error message): gitlab_token (401), gitlab_scope (403: a read_api token), gitlab_gone (404), gitlab (else). */
const codeOf = (status: number) => status === 401 ? 'gitlab_token' : status === 403 ? 'gitlab_scope' : status === 404 ? 'gitlab_gone' : 'gitlab';
export async function call(f: Fetch, conn: StoredGitlab, path: string, init?: { method?: string; body?: unknown }) {
  let r: Awaited<ReturnType<typeof gitlabApi>>;
  try { r = await gitlabApi(f, conn, path, init); } catch { throw new Error('gitlab_unreachable'); }
  if (!r.ok) throw new Error(codeOf(r.status));
  return r.body;
}
export const pidOf = (conn: StoredGitlab, path: string) => { const r = conn.status.repos.find(x => x.path === path); return r ? (r.id || encodeURIComponent(r.path)) : null; };

/** The project's board lists (first board, board order), its labels with colour and description. */
export async function projectLabels(f: Fetch, conn: StoredGitlab, path: string): Promise<{ lists: string[]; labels: RepoLabel[] }> {
  const pid = pidOf(conn, path);
  if (!pid) throw new Error('gitlab_gone');
  const [boards, raw] = await Promise.all([call(f, conn, `/projects/${pid}/boards`), call(f, conn, `/projects/${pid}/labels?per_page=${LABELS_MAX}&include_ancestor_groups=true`)]);
  const board = (Array.isArray(boards) ? boards : []).slice().sort((a: any, b: any) => (a?.id ?? 0) - (b?.id ?? 0))[0];
  const lists = (Array.isArray(board?.lists) ? board.lists : []).slice().sort((a: any, b: any) => (a?.position ?? 0) - (b?.position ?? 0))
    .map((l: any) => l?.label?.name).filter((n: unknown): n is string => typeof n === 'string' && !!n);
  const colours = new Map(labelsOf(raw).map(l => [l.name, l.color]));
  const labels = (Array.isArray(raw) ? raw : []).filter((l: any) => typeof l?.name === 'string' && l.name)
    .map((l: any) => ({ name: String(l.name), color: colours.get(String(l.name)) ?? '', description: String(l.description ?? '').slice(0, 200) }));
  return { lists, labels };
}

/**
 * What a label click writes (pure): `add` / `remove` for GitLab's update, and whether it moves the column. A list label
 * added = the column: every other list label the issue carries goes in the same update. A list label removed = out of
 * any column. `current`: the issue's labels as the thread knows them (`column` + `labels`).
 */
export function labelChange(lists: string[], current: string[], label: string, on: boolean): { add: string[]; remove: string[]; column: boolean } {
  const isList = lists.some(l => l === label);
  if (!on) return { add: [], remove: [label], column: isList };
  return { add: [label], remove: isList ? current.filter(l => lists.includes(l) && l !== label) : [], column: isList };
}

/** The issue's labels as GitLab returned them, split like the board: column = first list label, the rest with colours. */
export function boardLabels(lists: string[], names: string[], colours: Map<string, string>) {
  const column = lists.find(l => names.includes(l)) ?? null;
  const rest = names.filter(n => n !== column);
  const labelColors = rest.map(n => colours.get(n) ?? '');
  return { column, labels: rest, ...(labelColors.some(Boolean) ? { labelColors } : {}) };
}

/** Run a GitLab job: on the team hub in the GitHub Lambda (queued), inline on a standalone server. */
export async function runGitlab(deps: Deps, job: GitlabJob) {
  if (deps.queueGithub) return void await deps.queueGithub(job);
  console.log(`gitlab_${job.kind}`, job.thread, await gitlabJob(deps, job).catch(e => { console.error(`gitlab_${job.kind}_failed`, job.thread, (e as Error)?.message?.slice(0, 200)); return 'failed' }));
}
export function gitlabJob(deps: Deps, job: GitlabJob): Promise<string> {
  return job.kind === 'gllabel' ? labelGitlab(deps, job) : job.kind === 'gllabels' ? gitlabLabels(deps, job)
    : job.kind === 'glmergeinfo' ? gitlabMergeInfo(deps, job) : job.kind === 'glmerge' ? gitlabMerge(deps, job)
    : job.kind === 'glassign' ? assignGitlab(deps, job) : createGitlabIssue(deps, job);
}

export const FAIL_TEXT: Record<string, string> = {
  gitlab_token: 'GitLab refused the space\'s token (revoked or expired: a space admin replaces it in Settings › Work › GitLab)',
  gitlab_scope: 'the space\'s GitLab token can only read (it needs the api scope)',
  gitlab_gone: 'GitLab no longer finds the issue or the project',
  gitlab_unreachable: 'GitLab did not answer',
};

/** `gllabel`: adds / removes a label or moves the column; a system line names the human. Never throws (no SQS retry). */
export async function labelGitlab(deps: Deps, job: Extract<GitlabJob, { kind: 'gllabel' }>): Promise<'done' | 'failed' | 'duplicate'> {
  const t0 = await deps.store.getThread(job.thread);
  if (!t0) return 'failed';
  if (await deps.store.getMessage(t0.id, job.id)) return 'duplicate';
  const line = async (text: string) => {
    const msg: Message = { id: job.id, thread: t0.id, author: { kind: 'system', id: 'briefling' }, type: 'text', text, at: deps.now() };
    const r = await deps.store.upsertMessage(msg);
    if (r) await broadcast(deps, t0.space, { v: 2, type: 'event', event: 'message.created', data: r.message });
  };
  const verb = job.on ? 'Adding' : 'Removing';
  const t = await labelTarget(deps, job.thread, job.by);
  const conn = await gitlabConn(deps, t0.space);
  if (typeof t === 'string' || !conn || t.thread.board?.forge !== 'gitlab') { await line(`${verb} the label \`${job.label}\` was refused (${typeof t === 'string' ? t : 'not_gitlab'}).`); return 'failed'; }
  const { thread, space } = t;
  const name = space.names?.[job.by] ?? 'Member';
  const { repo, number } = thread.issue!;
  const f = fetchOf(deps);
  let next: { column: string | null; labels: string[]; labelColors?: string[] }, moved: boolean, shown: string;
  try {
    const { lists, labels } = await projectLabels(f, conn, repo);
    // GitLab creates a label it does not know when one is added: only the project's (and its groups') labels.
    const known = labels.find(l => l.name === job.label) ?? labels.find(l => sameLabel(l.name, job.label));
    if (job.on && !known) { await line(`${verb} the label \`${job.label}\` failed: ${repo} has no such label.`); return 'failed'; }
    shown = known?.name ?? job.label;
    const b = thread.board!;
    const ch = labelChange(lists, [...(b.column ? [b.column] : []), ...b.labels], shown, job.on);
    const pid = pidOf(conn, repo)!;
    const body: Record<string, string> = {};
    if (ch.add.length) body.add_labels = ch.add.join(',');
    if (ch.remove.length) body.remove_labels = ch.remove.join(',');
    const issue = await call(f, conn, `/projects/${pid}/issues/${number}`, { method: 'PUT', body });
    const names = labelsOf(issue?.labels).map(l => l.name);
    next = boardLabels(lists, names, new Map(labels.map(l => [l.name, l.color])));
    moved = ch.column;
  } catch (e) {
    const m = (e as Error)?.message ?? '';
    console.error('gitlab_label_failed', job.thread, m.slice(0, 200));
    await line(`${verb} the label \`${job.label}\` failed: ${FAIL_TEXT[m] ?? 'GitLab error'}. Not retried: try again from the thread.`);
    return 'failed';
  }
  await boardFollows(deps, thread, space, next);
  await line(moved ? (job.on ? `${name} moved the issue to the column \`${shown}\`.` : `${name} took the issue out of the column \`${shown}\`.`)
    : job.on ? `${name} added the label \`${shown}\`.` : `${name} removed the label \`${shown}\`.`);
  // The Board shows the new column now rather than at its next read (best effort).
  await pollGitlabSpace(deps, space.id, true).catch(e => logError('gitlab_poll_failed', { space: space.id, err: errOf(e) }));
  await wakeFlow(deps, space);
  return 'done';
}

/** After a label write: the thread's board state follows at once (the 5-minute pass confirms it), agent in charge from
 *  the assignment label (none while a turn runs). */
export async function boardFollows(deps: Deps, thread: StoredThread, space: Space, next: { column: string | null; labels: string[]; labelColors?: string[] }) {
  const upd = await mutateThread(deps, thread.id, { type: 'noop' }, undefined, undefined, x => {
    if (!x.board) return x;
    const { labelColors: _, ...rest } = x.board;
    return { ...x, board: { ...rest, column: next.column, labels: next.labels, ...(next.labelColors ? { labelColors: next.labelColors } : {}) }, owner: x.facts.turnActive ? x.owner : ownerOf(next.labels, space) };
  });
  await broadcast(deps, thread.space, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(upd) });
}

/** `gllabels`: the picker of one connection: the project's labels (list labels apart, as `columns`). */
export async function gitlabLabels(deps: Deps, job: Extract<GitlabJob, { kind: 'gllabels' }>): Promise<'done' | 'failed'> {
  const fail = async (code: string) => { await deps.sender.send(job.conn, { v: 2, type: 'error', code, ref: job.client_id }); return 'failed' as const; };
  const t = await labelTarget(deps, job.thread, job.by);
  if (typeof t === 'string') return fail(t);
  const conn = await gitlabConn(deps, t.space.id);
  if (!conn) return fail('no_issue');
  try {
    const { lists, labels } = await projectLabels(fetchOf(deps), conn, t.thread.issue!.repo);
    await deps.sender.send(job.conn, { v: 2, type: 'labels', client_id: job.client_id, thread: t.thread.id, labels: labels.filter(l => !lists.includes(l.name)), columns: lists });
    return 'done';
  } catch (e) {
    const m = (e as Error)?.message ?? '';
    console.error('gitlab_labels_failed', job.thread, m.slice(0, 200));
    return fail(m === 'gitlab_token' || m === 'gitlab_scope' ? m : 'gitlab_unreachable');
  }
}

/**
 * `glnewissue`: the approved « Create this issue? » card of a GitLab-driven space. Same steps as GitHub
 * (githubJobs.createProposedIssue): claim the card, create the issue with the space's token (no label), record its
 * number at once, open its thread `project#N` with the body as the first GitLab card and a line naming the human.
 */
export async function createGitlabIssue(deps: Deps, job: Extract<GitlabJob, { kind: 'glnewissue' }>): Promise<'done' | 'refused' | 'failed'> {
  const src = await deps.store.getThread(job.thread);
  let card = src ? await deps.store.getMessage(src.id, job.msg) : null;
  let p = card?.type === 'issue' ? card.newIssue : undefined;
  if (!src || !card || !p || p.status !== 'pending' || p.claimed || p.approver !== job.by) return 'refused';
  const write = async (next: NewIssue, show = true) => {
    const r = await deps.store.upsertMessage({ ...card!, newIssue: next, rev: (card!.rev ?? 0) + 1 });
    if (!r) return false;
    card = r.message; p = next;
    if (show) await broadcast(deps, src.space, { v: 2, type: 'event', event: 'message.updated', data: r.message });
    return true;
  };
  if (!(await write({ ...p, claimed: true }, false))) return 'refused'; // another delivery claimed it
  const fail = async (error: NonNullable<NewIssue['error']>) => { await write({ ...p!, status: 'failed', claimed: false, error }); return 'failed' as const; };
  const space = await deps.store.getSpace(src.space);
  const conn = space ? await gitlabConn(deps, space.id) : null;
  if (!space || !conn || !gitlabDriven(space) || !conn.status.repos.some(r => r.path === p!.repo) || !space.trusted.includes(job.by)) return fail('refused');
  // Where it starts (hub/src/issuestart.ts): the first state's list label (when the board has that list), the label of
  // the role acting there for its agent (created explicitly when missing, as glassign does), the approval marker. Labels
  // go with the creation (one write; only labels the project defines, GitLab would create others silently). A failure
  // here never stops the creation.
  const st = await issueStart(deps, space).catch(e => { console.error('gitlab_issue_start_failed', (e as Error)?.message?.slice(0, 200)); return null; });
  let column: string | null = null, label: string | null = null;
  if (st) {
    try {
      const { lists, labels } = await projectLabels(fetchOf(deps), conn, p.repo);
      column = lists.find(l => l.toLowerCase() === st.column.toLowerCase()) ?? null;
      if (st.role && st.agent) {
        const l = roleLabel(labels.map(x => x.name), st.role, st.agent);
        if (l.create) {
          try { await call(fetchOf(deps), conn, `/projects/${pidOf(conn, p.repo)}/labels`, { method: 'POST', body: { name: l.name, color: '#1d76db', description: `Assigned to the agent ${st.agent} (briefling)` } }); }
          catch (e) { if (!(await projectLabels(fetchOf(deps), conn, p.repo)).labels.some(x => x.name === l.name)) throw e; } // 409: made meanwhile
        }
        label = l.name;
      }
    } catch (e) { console.error('gitlab_issue_labels_failed', ((e as Error)?.message ?? '').slice(0, 200)); column = label = null; }
  }
  const startLabels = [column, label].filter((l): l is string => !!l);
  let issue: { number: number; url: string; createdAt: string };
  try {
    const x = await call(fetchOf(deps), conn, `/projects/${pidOf(conn, p.repo)}/issues`, { method: 'POST', body: { title: p.title, description: publishable(p.body) + approvedMark(job.by),
      ...(startLabels.length ? { labels: startLabels.join(',') } : {}) } });
    if (!Number(x?.iid)) throw new Error('gitlab');
    issue = { number: Number(x.iid), url: String(x.web_url ?? ''), createdAt: typeof x.created_at === 'string' ? x.created_at : new Date(deps.now()).toISOString() };
  } catch (e) {
    console.error('gitlab_newissue_failed', job.thread, ((e as Error)?.message ?? '').slice(0, 200));
    return fail('gitlab');
  }
  // From here on the issue exists: recorded at once, a retry would duplicate it.
  await write({ ...p, number: issue.number, url: issue.url });
  try {
    const name = space.names?.[job.by] ?? 'Member';
    const id = await issueThread(deps, space, conn, p.repo, p.title, p.body, issue, job.by,
      `${name} created this issue from "${src.title}", proposed by ${p.by[0].toUpperCase() + p.by.slice(1)}.${startNote(st, column, label)}`);
    await write({ ...p, status: 'done', claimed: false, thread: id });
    await wakeFlow(deps, space);
    return 'done';
  } catch (e) {
    console.error('gitlab_newissue_thread_failed', job.thread, (e as Error)?.message?.slice(0, 200));
    return fail('thread');
  }
}

/** The thread of an issue the hub just created: one per issue (the board pass may have seen it first), body card, line. */
async function issueThread(deps: Deps, space: Space, conn: StoredGitlab, repo: string, title: string, text: string,
  issue: { number: number; url: string; createdAt: string }, by: string, line: string): Promise<string> {
  const id = await deps.store.claimIssueThread(space.id, issueKey(repo, issue.number), deps.newId());
  const made = createdBodyCard(id, issue.number, issue.url, issue.createdAt, publishable(text));
  // Written on GitLab by the token's user: the card says so, as the board pass will.
  const body: Message = { ...made, gh: { ...made.gh!, login: conn.status.user, forge: 'gitlab' } };
  if (await deps.store.getThread(id)) return id;
  const thread: StoredThread = await mutateThread(deps, null, { type: 'noop' }, { id, space: space.id, title, owner: ownerOf([], space), kind: 'thread', opener: by }, undefined,
    f => ({ ...f, issue: { repo, number: issue.number, url: issue.url },
      board: { node: `gl:${repo}#${issue.number}`, column: null, labels: [], state: 'OPEN', vetting: false, sig: '', body: body.id, forge: 'gitlab' } }));
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(thread) });
  const r = await deps.store.upsertMessage(body);
  if (r) await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: r.message });
  const msg: Message = { id: deps.newId(), thread: id, author: { kind: 'system', id: 'briefling' }, type: 'text', at: deps.now(), text: line };
  await deps.store.upsertMessage(msg);
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: msg });
  return id;
}
