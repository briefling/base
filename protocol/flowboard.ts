// Flow on a GitLab board (plan « Workflow des agents sur un board GitLab », step 1; hub/src/flowgitlab.ts, plugin
// hermes-plugin/briefling/flow/backends/gitlab.py). The plugin's engine reads the board and writes on it through the hub,
// which calls GitLab with the space's token: the token never leaves the hub, the agent only gets the data below.
// Frames of an instance (outside a turn: the engine's tick runs between turns), for an agent it serves, staffed in the
// flow of a space driven by its GitLab board:
//   board.read  {space, agent, ref?}                     -> board.items {me, items}  (ref: that issue only, [] when closed)
//   board.write {space, agent, ref, op, column|add+remove|body} -> board.written
// op: move (column = one of the board's list labels: added, every other list label removed in the same update), labels
// (add / remove; a label the project does not define is refused, except the engine's own flags, which GitLab then
// creates), comment (a note), status (the agent's single status note, edited in place, else created). Every note body
// carries the agent's marker `<!-- uns:agent=<agent> -->` (the hub adds it when missing, refuses another agent's).
// Errors: bad_frame, forbidden, not_board (not driven by a GitLab board), not_staffed (no role in the space's flow),
// repo_not_attached, bad_column, bad_label, bad_body, too_big, gitlab_token, gitlab_scope, gitlab_gone, gitlab_unreachable.

/** A note of the issue, oldest first. `trusted`: Developer or more in the project, an agent identity of the space, or the token's user. */
export interface BoardNote { id: number; author: string; trusted: boolean; body: string; created: string }
/** A merge request that closes the issue (« Closes #N »), open. mergeable: MERGEABLE | CONFLICTING | UNKNOWN; ci: SUCCESS | FAILURE | PENDING | null. */
export interface BoardMr { number: number; url: string; head: string; mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'; ci: 'SUCCESS' | 'FAILURE' | 'PENDING' | null;
  author: string; trusted: boolean; created: string }
/** An open issue as the engine reads it. column: the first board list label it carries (board order), left out of labels. */
export interface BoardItem { repo: string; number: number; title: string; url: string; column: string | null; labels: string[];
  author: string; trusted: boolean; created: string; notes: BoardNote[]; mrs: BoardMr[]; approved?: string }

/** Notes read per issue (the latest ones), MRs per issue, issues per project (one page). */
export const BOARD_NOTES_MAX = 30, BOARD_MRS_MAX = 5, BOARD_ISSUES_MAX = 100;
/** A note body kept whole up to this; longer ones keep their head and tail (the status marker is at the end). */
export const BOARD_NOTE_KEEP = 2500, BOARD_NOTE_TAIL = 300;
/** A reply above this is cut again (shorter notes), then refused too_big: the hub's frames stay below API Gateway's 128 KB. */
export const BOARD_REPLY_MAX = 110_000;
/** A note written by an agent. */
export const BOARD_BODY_MAX = 20_000;
export const BOARD_LABELS_MAX = 20;
/** An item of a GitLab board: `group/sub/project#N` (the path is also checked with GITLAB_PATH_RE). */
export const BOARD_REF_RE = /^(.{3,255})#([1-9][0-9]{0,8})$/;
export const BOARD_OPS = ['move', 'labels', 'comment', 'status'] as const;
/** Labels the engine sets on its own (protocol of unstrikeable, flow/model.py): accepted even when the project has not defined them. */
export const ENGINE_LABELS = ['needs:vetting', 'needs:human', 'agent:lost', 'agent:pause', 'spec:question'] as const;
/** The marker of an agent's note, and the one of its status note (flow/status.py). */
export const agentMark = (agent: string) => `<!-- uns:agent=${agent} -->`;
export const STATUS_MARK_RE = /<!-- (?:uns|gha):status agent=(\S+) state=\w+ since=\d+ beat=\d+(?: kind=\S+)? -->/;
export const AGENT_MARK_RE = /<!-- (?:uns|gha):agent=(\S+) -->/g;
