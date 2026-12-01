// Forge: what the hub reads and writes on the code host of a space (board, issues, labels, pull requests, merge, CI,
// commits of the flow config). Callers (githubJobs, board, flowgit, memimport, ci, details, radar) only know this
// interface and its neutral codes; `github.ts` implements it with the GitHub App. Error codes are thrown as the
// `Error` message: every implementation maps its host's answers onto them.
import type { GhItem, ThreadSummary, Message, MergeBlock, RepoLabel, CiReason, PrError, PrState } from '../../protocol/frames.ts';

export interface Forge {
  /** Organization project `owner`, number `number`. `issues`: the issues of `items` with what a board-driven space needs. */
  project(owner: string, number: number): Promise<{ id: string; title: string; url: string; items: GhItem[]; issues?: BoardIssue[]; columns?: string[] }>;
  /** The Project's Status field (its options are the board's columns, in board order); null when it has none. */
  statusField(owner: string, number: number): Promise<{ field: string; options: StatusOption[] } | null>;
  /** Replaces the Status field's options with `options` (an option with `id` keeps it: the items keep their value; one
   *  without is created; one left out is DELETED with every item's value: callers never leave one out). Returns them. */
  setStatusOptions(owner: string, field: string, options: StatusOption[]): Promise<StatusOption[]>;
  /** Body, latest comments and linked PRs of these issues (node ids), read with the installation of `owner`. */
  issueDetails(owner: string, nodes: string[]): Promise<IssueDetail[]>;
  /** `login` has write access (triage or more) to `repo`: App tokens see private org members as NONE. */
  canWrite(repo: string, login: string): Promise<boolean>;
  /** Body made publishable first (`publishable`), then `extra.tail` as is (the hub's own marker, never an agent's text); `extra.labels`: existing labels only. createdAt: ISO date from GitHub (the body card's id derives from it). */
  createIssue(repo: string, title: string, body: string, extra?: { tail?: string; labels?: string[] }): Promise<{ number: number; url: string; nodeId: string; createdAt?: string }>;
  /** `owner`: organization of the Project (picks the App installation). Returns the Project item's id (GitHub). */
  addToProject(owner: string, projectId: string, contentNodeId: string): Promise<string | void>;
  /** Sets the single-select field `field` of Project item `item` to option `option` (an issue's Status = its column). */
  setItemStatus?(owner: string, projectId: string, item: string, field: string, option: string): Promise<void>;
  /** Issue `issueNode` is blocked by `blockingNode` (GitHub issue dependencies), organization `owner`. Already there = ok. */
  addBlockedBy(owner: string, issueNode: string, blockingNode: string): Promise<void>;
  /** Labels defined in `repo` (first REPO_LABELS_MAX). */
  repoLabels(repo: string): Promise<RepoLabel[]>;
  /** Adds (on) or removes `label` on the issue; returns the issue's labels after the change. Adding a label the repo
   *  does not define throws LABEL_UNKNOWN (GitHub would create it). Removing one the issue no longer has is not an error. */
  /** The issue's labels after the change, with their colours (`labelColors` as on `GhItem`). */
  setLabel(repo: string, number: number, label: string, on: boolean): Promise<Pick<GhItem, 'labelColors'> & { labels: string[] }>;
  /** Open PRs that close the issue (node id `issueNode`, organization `owner`): `owner/name` + number. */
  openPrs(owner: string, issueNode: string): Promise<{ repo: string; number: number }[]>;
  /** The PR as a merge needs it (REST: `mergeable_state` is computed by GitHub, no checks permission needed). */
  pull(repo: string, number: number): Promise<PullInfo>;
  /** Squash merge at exactly `sha` (GitHub refuses if the head moved: MERGE_MOVED; not mergeable: MERGE_REFUSED). */
  merge(repo: string, number: number, sha: string, title: string): Promise<{ sha: string }>;
  /** Deletes the branch `ref` of `repo` (already gone is not an error). */
  deleteBranch(repo: string, ref: string): Promise<void>;
  // Flow config, git source (docs/design-flow.md § 4.2)
  /** Head commit of `branch`. */
  branchHead(repo: string, branch: string): Promise<string>;
  /** The repo's default branch (memory import). */
  defaultBranch(repo: string): Promise<string>;
  /** Commit `sha`'s tree id and every blob in it: path -> blob id (a truncated tree throws). */
  commitTree(repo: string, sha: string): Promise<{ tree: string; blobs: Map<string, string> }>;
  /** A blob's text (UTF-8). */
  blobText(repo: string, sha: string): Promise<string>;
  /** One commit over `parent` (its tree `baseTree` with `changes`: text = new content, null = deleted), then `branch`
   *  moved to it without force: a push in between throws REF_MOVED. Returns the new commit. */
  commitFiles(repo: string, branch: string, parent: string, baseTree: string, changes: { path: string; text: string | null }[], message: string): Promise<string>;
  /** Last commit touching `path` on `branch` (sha, author name), null if none. */
  lastCommit(repo: string, branch: string, path: string): Promise<{ sha: string; author: string } | null>;
  /** Open issues of `repo`, most recently updated first, one page of OPEN_ISSUES_PAGE (raw: Radar sources map them). */
  openIssues(repo: string): Promise<any[]>;
}
/** Open issues read per repo (one page): a full page means older open issues may be missing. */
export const OPEN_ISSUES_PAGE = 100;
/** A single-select option of a Project field (GitHub: `ProjectV2SingleSelectFieldOptionInput`; colour from its enum). */
export interface StatusOption { id?: string; name: string; color: string; description: string }
/** The branch moved since the commit was prepared (flow config commit). */
export const REF_MOVED = 'ref_moved';
export interface PullInfo { number: number; title: string; url: string; state: 'open' | 'closed'; merged: boolean; draft: boolean;
  mergeable: boolean | null; mergeableState: string; sha: string; headRef: string; headRepo: string; baseRef: string; defaultBranch: string }
export const MERGE_MOVED = 'merge_moved';
export const MERGE_REFUSED = 'merge_refused';
/**
 * Why a PR can't be merged now, from `mergeableState` (GitHub's `mergeable_state` vocabulary: another forge maps onto it) (null = mergeable). `unstable` = a check or status
 * is not green (failed or still running); `clean` and `has_hooks` merge. `unknown` (or `mergeable` null) = GitHub is
 * still computing: the caller reads again once before answering it.
 */
export function mergeBlock(p: PullInfo): MergeBlock | null {
  if (p.merged) return 'merged';
  if (p.state !== 'open') return 'closed';
  if (p.draft) return 'draft';
  if (p.baseRef !== p.defaultBranch) return 'base';
  if (p.mergeable === false || p.mergeableState === 'dirty') return 'conflict';
  const s: Record<string, MergeBlock | null> = { clean: null, has_hooks: null, unstable: 'checks', blocked: 'blocked', behind: 'behind', draft: 'draft' };
  return p.mergeable === null || !(p.mergeableState in s) ? 'unknown' : s[p.mergeableState];
}
/** `setLabel` on: the repo does not define that label. */
export const LABEL_UNKNOWN = 'label_unknown';

/** Error message when the GitHub App is not installed on the organization (the Board shows it instead of staying empty). */
export const NOT_INSTALLED = 'not_installed';

/** An issue of the Project, as the board-driven sync needs it (light: read on every poll). */
export interface BoardIssue { node: string; repo: string; number: number; url: string; title: string; state: 'OPEN' | 'CLOSED'; column: string | null;
  author: string; assoc: string; labels: string[]; labelColors?: string[]; updatedAt: string; prs: string[] }
/** Comment or linked PR of an issue (detail read only when the issue moved). */
export interface GhPost { id: number; login: string; assoc: string; body: string; url: string; createdAt: string; updatedAt: string; title?: string; state?: string }
export interface IssueDetail { node: string; body: string; url: string; createdAt: string; editedAt: string; comments: GhPost[]; prs: GhPost[] }

/** Issue body: the thread's summary if any, otherwise the initial request. No link to the app (private). */
/**
 * Text the briefling App publishes on GitHub: HTML comments opened as text (`&lt;!--`), so a quoted or agent-written
 * `<!-- uns:agent=x -->` marker can't pass for an unstrikeable agent's comment (GitHub hides comments, the App is trusted).
 */
export const publishable = (text: string) => text.replace(/<!--/g, '&lt;!--');

export function issueBody(title: string, summary: ThreadSummary | null, msgs: Message[], names: (id: string) => string): string {
  const parts: string[] = [];
  if (summary) {
    parts.push(summary.status);
    if (summary.decisions.length) parts.push('**Decided**\n' + summary.decisions.map(d => `- ${d}`).join('\n'));
    if (summary.next_steps.length) parts.push('**Next**\n' + summary.next_steps.map(e => `- ${e.who}: ${e.what}`).join('\n'));
  } else {
    const first = msgs.find(m => m.author.kind === 'human' && m.type === 'text');
    if (first) parts.push(`${names(first.author.id)}:\n\n` + first.text.split('\n').map(l => `> ${l}`).join('\n'));
  }
  parts.push(`---\n_Issue opened from briefling, thread "${title}"._`);
  return parts.join('\n\n').slice(0, 60_000);
}

// ---------------------------------------------------------------- CI and PR readers (restricted tokens)
/** A check run or a commit status, as read from GitHub's rollup. state: check run status (QUEUED, IN_PROGRESS,
 *  COMPLETED, WAITING, PENDING, REQUESTED) or commit status state (PENDING, EXPECTED, SUCCESS, FAILURE, ERROR). */
export interface CiContext { kind: 'check' | 'status'; name: string; state: string; conclusion: string | null; url: string }
/** What GitHub says about one commit: its contexts, or why it could not be read. */
export type CiRead = { contexts: CiContext[] } | { missing: true } | { reason: CiReason };
export interface CiReader {
  /** The CI of these commits of one organization's repos (key `repo@sha`). Throws on a transient failure (retried at the next poll). */
  read(org: string, commits: { repo: string; sha: string }[]): Promise<Map<string, CiRead>>;
}
export const ciKey = (repo: string, sha: string) => `${repo.toLowerCase()}@${sha}`;

/** Pull requests of pushed heads, read with a token restricted to `pull_requests: read` on these repos. */
export interface PrReader { read(org: string, heads: { repo: string; sha: string; branch?: string }[]): Promise<{ prs: PrState[]; errors: PrError[] }> }

/** What the Radar pass reads (a Forge restricted to reading the space's repos). */
export type SourceReader = Pick<Forge, 'openIssues' | 'defaultBranch' | 'branchHead' | 'commitTree' | 'blobText'>;
