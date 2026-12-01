// GitLab connection of a space (GitLab boards plan, step 2; hub/src/gitlab.ts, client/src/gitlabview.ts). A space admin
// gives a GitLab access token (project or group token, a personal one is accepted but reaches every project of its
// owner) and the projects the space works on. The token stays on the hub: it is stored apart from the space record
// (`SPACE#<s>` / `GITLAB#conn`), never sent back to a client nor put in an agent's context; the client only gets the
// `GitlabStatus` below. The instance is gitlab.com by default, or the https URL a global admin names (a self-managed
// GitLab); the team hub (AWS Lambda) refuses an address inside a network, a standalone server reaches its internal one. The hub rotates the token itself before it
// expires (ROTATE_BEFORE_DAYS, ROTATE_DAYS): that needs the `api` or `self_rotate` scope.
// Pure helpers shared by the hub and the client.

export const GITLAB_COM = 'https://gitlab.com';
/** Projects of one connection (same bound as the GitHub repos). */
export const GITLAB_REPOS_MAX = 20;
export const GITLAB_TOKEN_MAX = 512;
/** A token as GitLab prints it (`glpat-…` and the like): printable ASCII, no blank. */
export const GITLAB_TOKEN_RE = /^[\x21-\x7e]{16,512}$/;
/** Full path of a project: `group/subgroup/…/project`, at least a namespace and a name (GitLab path segments). */
export const GITLAB_PATH_RE = /^(?=.{3,255}$)[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*){1,20}$/;

/** Kind of token, from its user: GitLab names the bot of a project token `project_<id>_bot_…`, a group's `group_<id>_bot_…`. */
export type GitlabTokenKind = 'project' | 'group' | 'bot' | 'personal';
/** A project the token reaches: canonical path, numeric id, page, the token's access level there (10 guest … 50 owner, 0 = unknown). */
export interface GitlabRepo { path: string; id: number; url: string; level: number }
/** What the client sees of a connection (never the token). */
export interface GitlabStatus {
  base: string; kind: GitlabTokenKind; name: string; user: string;
  /** Scopes of the token, null when GitLab does not tell (older instance). */
  scopes: string[] | null;
  /** Expiry day (YYYY-MM-DD), null = never. */
  expiresAt: string | null;
  /** Last rotation done by the hub (ms), null = never (the token as pasted). */
  rotatedAt: number | null;
  /** The hub could not rotate the token: « GitLab token to replace » until a new one is pasted. */
  alert?: { code: string; at: number };
  repos: GitlabRepo[]; at: number; by: string;
  /** Saved « without certificate check » (a global admin's choice): the instance's certificate is not verified on its calls. */
  insecure?: true;
}

/** The hub rotates the token this many days before it expires… */
export const ROTATE_BEFORE_DAYS = 7;
/** …and asks GitLab for a new token valid this long (about one rotation a month). */
export const ROTATE_DAYS = 30;
/** The token expires within ROTATE_BEFORE_DAYS (expiry day `YYYY-MM-DD`, end of that day UTC); never expiring = never due. */
export const rotateDue = (expiresAt: string | null, now: number) =>
  !!expiresAt && Date.parse(`${expiresAt}T23:59:59Z`) - now <= ROTATE_BEFORE_DAYS * 86_400_000;

/**
 * The base URL an admin typed, normalised (`https://host[:port][/path]`, no trailing slash), or null: https only, no
 * credentials, query nor fragment.
 */
export function gitlabBase(x: string): string | null {
  let u: URL;
  try { u = new URL(x.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !u.hostname) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/**
 * One line of the projects field -> its full path, or null: a bare `group/sub/project`, or a page of the instance
 * `base` (`https://gitlab.com/group/project`, `….git`, `…/-/issues` and the like trimmed). A page of another instance is null.
 */
export function gitlabPath(line: string, base: string): string | null {
  let x = line.trim();
  if (!x) return null;
  if (/^https?:\/\//i.test(x)) {
    let u: URL;
    try { u = new URL(x); } catch { return null; }
    const b = new URL(base);
    const prefix = b.pathname.replace(/\/+$/, '');
    if (u.origin !== b.origin || !(u.pathname === prefix || u.pathname.startsWith(`${prefix}/`))) return null;
    x = decodeURIComponent(u.pathname.slice(prefix.length));
  }
  x = x.replace(/^\/+|\/+$/g, '').replace(/\/-(?:\/.*)?$/, '').replace(/\.git$/, '');
  return GITLAB_PATH_RE.test(x) ? x : null;
}

/** The projects field (one per line) -> paths (deduplicated, case-insensitive like GitLab) and the lines refused. */
export function gitlabPaths(text: string, base: string): { paths: string[]; bad: string[] } {
  const paths: string[] = [], bad: string[] = [];
  for (const line of text.split('\n').map(l => l.trim()).filter(Boolean)) {
    const p = gitlabPath(line, base);
    if (!p) bad.push(line);
    else if (!paths.some(q => q.toLowerCase() === p.toLowerCase())) paths.push(p);
  }
  return { paths, bad };
}

export function gitlabKind(username: string, bot: boolean): GitlabTokenKind {
  if (/^project_\d+_bot/.test(username)) return 'project';
  if (/^group_\d+_bot/.test(username)) return 'group';
  return bot ? 'bot' : 'personal';
}

/** The token can be used by the hub: `api` (read and write) or `read_api` (read only, the writes will be refused). */
export const gitlabScopesOk = (scopes: string[] | null) => scopes === null || scopes.includes('api') || scopes.includes('read_api');
/** The token is read-only (no `api` scope): the board writes (labels, column, issue, merge) need `api`. */
export const gitlabReadOnly = (scopes: string[] | null) => !!scopes && !scopes.includes('api');
