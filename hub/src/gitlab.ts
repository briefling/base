// GitLab connection of a space (protocol/gitlab.ts; GitLab boards plan, step 2). Frames of the space's admins (global
// admin or admin of that space, as for its Settings):
//   gitlab.get    {space}                          -> gitlab.state (status, or null when not connected)
//   gitlab.save   {space, token?, base?, repos}    -> gitlab.state, after checking the token and every project on GitLab
//   gitlab.delete {space}                          -> gitlab.state (null)
// The token is stored apart from the space record (`SPACE#<s>` / `GITLAB#conn`), read only by the hub, never sent back
// nor logged; `gitlab.save` without `token` keeps the stored one (a change of projects), and a new base URL needs a new
// token. Base URL: gitlab.com by default, or the https URL of the space's own instance, set by a global admin; the team
// hub refuses an address of a private network or of the machine (anti-SSRF: the name is checked at the save and every
// address it resolves to at each call, `nodeFetch` guard), a standalone server (`deps.gitlab.privateOk`) reaches its
// internal GitLab. `insecure` (a global admin too): that instance's certificate is not checked, on its calls only
// (`nodeFetch`, never NODE_TLS_REJECT_UNAUTHORIZED); the token can then be read by whoever sits on the path. Unlike the GitHub repos (an App installed per org, hence `repoOrgs`), the token is the admin's own
// grant: it reaches what its owner gave it, so a space admin may connect it without a global admin.
// Refusals (`error.code`, `detail` = the project when it is about one): gitlab_base, gitlab_token (GitLab refused it),
// gitlab_scope (neither api nor read_api), gitlab_expired, gitlab_repo (a project the token cannot read),
// gitlab_unreachable (network, timeout, 5xx), gitlab_tls (the instance's certificate is not trusted: an internal CA
// goes in NODE_EXTRA_CA_CERTS, briefling.app/docs/self-hosted « Your own GitLab »), gitlab_rotating (a rotation is under way: save again in a minute).
//
// Rotation: once a day (schedule `<space>.gitlab`), a token that expires within ROTATE_BEFORE_DAYS
// is rotated by the hub itself (`…/access_tokens/self/rotate`, new expiry ROTATE_DAYS ahead). GitLab revokes the old
// token at once, so: a conditional write takes the lock (`rotating`) before the call, the new token is written right
// after the answer, before anything else, and a token that may be revoked is never rotated again (GitLab's reuse
// detection would revoke the whole token family). A lock left by a run that died: the stored token is checked first,
// rotated only if it still works. A failure keeps the token, sets `status.alert` (Settings) and posts « GitLab token to
// replace » in the space's General room once; replacing it by hand (`gitlab.save` with a token) clears it.
import type { HubFrame, Message, Principal } from '../../protocol/frames.ts';
import { generalId } from '../../protocol/frames.ts';
import { GITLAB_COM, GITLAB_PATH_RE, GITLAB_REPOS_MAX, GITLAB_TOKEN_RE, ROTATE_DAYS, gitlabBase, gitlabKind, gitlabScopesOk, rotateDue,
  type GitlabRepo, type GitlabStatus } from '../../protocol/gitlab.ts';
import { broadcast, canAdmin, need, str, type Deps } from './router.ts';
import type { HubModule } from './modules.ts';
import { markFirstStep } from './firststeps.ts';
import { dropGitlabBoard, refreshGitlabBoard } from './gitlabboard.ts';
import { nodeFetch, PRIVATE_CODE, privateHost } from './proxyfetch.ts';
import { log, logError } from './log.ts';

const KIND = 'GITLAB';
const ID = 'conn';
const TIMEOUT_MS = 8000;
/** Calls of a rotation: the Routine Lambda stops at 10 s, and dying between GitLab's answer and the write loses the token. */
const ROTATE_CALL_MS = 3500;
const DAY = 86_400_000;
/** A lock older than this was left by a run that died (the Lambdas stop at 30 s). */
export const ROTATE_LOCK_MS = 5 * 60_000;
/** Daily, at night (Paris), when nobody is saving the Settings. */
export const ROTATE_CRON = 'cron(17 4 ? * * *)';
export const gitlabSchedule = (space: string) => `${space}.gitlab`.slice(0, 64);
/** What the store keeps (the token never leaves this file but towards GitLab). */
export interface StoredGitlab { id: string; version: number; base: string; token: string; status: GitlabStatus; rotating?: number
  /** The instance's certificate is not checked (the admin's choice, Settings). */
  insecure?: boolean }
/** What a call needs of a connection. */
export type GitlabCall = Pick<StoredGitlab, 'base' | 'token' | 'insecure'>;
type Fetch = typeof fetch;
/** No fetch given (the team hub's Lambdas): node:https with the private-address guard. One per process. */
let guarded: Fetch | null = null;
/** The HTTP client of every GitLab call: the deps' (a standalone server's, a test's fake), else the guarded one. */
export const glFetch = (deps: Pick<Deps, 'gitlab'>): Fetch => deps.gitlab?.fetch ?? (guarded ??= nodeFetch({ guard: true }));
export interface GitlabFire { space: string; gitlab: true }

type Reply = (f: HubFrame) => Promise<boolean>;

/** The stored connection of a space (later steps read the board with it), null when not connected. */
export const gitlabConn = (deps: Pick<Deps, 'store'>, space: string) => deps.store.getItem<StoredGitlab>(space, KIND, ID);

class GitlabError extends Error { code: string; detail?: string; constructor(code: string, detail?: string) { super(code); this.code = code; this.detail = detail } }

/** `<base>/api/v4<path>` with the token: the JSON, or `{status}` for a 4xx. Network failures, redirects and 5xx throw gitlab_unreachable. */
export async function gitlabApi(f: Fetch, c: GitlabCall, path: string, init: { method?: string; body?: unknown; ms?: number } = {}): Promise<{ ok: true; body: any } | { ok: false; status: number }> {
  const { base, token } = c;
  let r: Response;
  try {
    // Bearer, not PRIVATE-TOKEN: fetch drops Authorization on a cross-origin redirect, and a redirect is refused anyway.
    r = await f(`${base}/api/v4${path}`, { method: init.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(init.ms ?? TIMEOUT_MS),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      // read by nodeFetch only (its Agent without certificate check): the global fetch ignores it and still checks
      ...(c.insecure ? { insecure: true } : {}) } as RequestInit);
  } catch (e) { throw new GitlabError(privateError(e) ? 'gitlab_base' : tlsError(e) ? 'gitlab_tls' : 'gitlab_unreachable') }
  if (r.status >= 500 || (r.status >= 300 && r.status < 400)) throw new GitlabError('gitlab_unreachable');
  if (!r.ok) return { ok: false, status: r.status };
  if (r.status === 204) return { ok: true, body: null }; // DELETE (a branch): no content
  try { return { ok: true, body: await r.json() } } catch { throw new GitlabError('gitlab_unreachable') }
}

/** The guard refused the address (an instance name that now resolves inside the network). */
const privateError = (e: unknown): boolean => { for (let x: any = e, i = 0; x && i < 5; x = x.cause, i++) if (x.code === PRIVATE_CODE) return true; return false; };

/** Node's codes for a certificate it cannot trust (an internal CA not given with NODE_EXTRA_CA_CERTS, a wrong name, expired). */
const TLS_CODES = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_UNTRUSTED', 'CERT_REVOKED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'HOSTNAME_MISMATCH']);
/** The certificate refused, in the error or its causes (fetch wraps it: TypeError « fetch failed », cause = the TLS error). */
export function tlsError(e: unknown): boolean {
  for (let x: any = e, i = 0; x && i < 5; x = x.cause, i++) if (TLS_CODES.has(String(x.code ?? ''))) return true;
  return false;
}

const levelOf = (p: any): number => Math.max(Number(p?.permissions?.project_access?.access_level) || 0, Number(p?.permissions?.group_access?.access_level) || 0);
const dayOf = (x: unknown): string | null => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x) ? x.slice(0, 10) : null;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The token itself (`/personal_access_tokens/self`, also answered for project and group tokens). Throws GitlabError. */
async function tokenInfo(f: Fetch, c: GitlabCall, now: number, ms?: number) {
  const self = await gitlabApi(f, c, '/personal_access_tokens/self', { ms });
  // 401: unknown, revoked or expired token. An instance older than 15.5 has no `self` (404): /user says if the token works.
  if (!self.ok && self.status !== 404) throw new GitlabError('gitlab_token');
  const t = self.ok ? self.body : null;
  if (t && (t.active === false || t.revoked === true)) throw new GitlabError('gitlab_token');
  const scopes: string[] | null = t && Array.isArray(t.scopes) ? t.scopes.filter((s: unknown) => typeof s === 'string') : null;
  if (!gitlabScopesOk(scopes)) throw new GitlabError('gitlab_scope');
  const expiresAt = dayOf(t?.expires_at);
  if (expiresAt && Date.parse(`${expiresAt}T23:59:59Z`) < now) throw new GitlabError('gitlab_expired');
  return { scopes, expiresAt, name: String(t?.name ?? '').slice(0, 100) };
}

/** Checks the token and every project on the instance; the status the client will see. Throws GitlabError. */
export async function checkGitlab(f: Fetch, base: string, token: string, paths: string[], now: number, by: string, insecure = false): Promise<GitlabStatus> {
  const c: GitlabCall = { base, token, ...(insecure ? { insecure } : {}) };
  const { scopes, expiresAt, name } = await tokenInfo(f, c, now);
  const me = await gitlabApi(f, c, '/user');
  if (!me.ok) throw new GitlabError('gitlab_token');
  const user = String(me.body?.username ?? '').slice(0, 100);
  // In parallel: the Message Lambda has 30 s, each call up to TIMEOUT_MS.
  const repos: GitlabRepo[] = await Promise.all(paths.map(async p => {
    const r = await gitlabApi(f, c, `/projects/${encodeURIComponent(p)}`);
    if (!r.ok || typeof r.body?.path_with_namespace !== 'string') throw new GitlabError('gitlab_repo', p);
    return { path: r.body.path_with_namespace, id: Number(r.body.id) || 0, url: typeof r.body.web_url === 'string' && r.body.web_url.startsWith(`${base}/`) ? r.body.web_url : `${base}/${r.body.path_with_namespace}`, level: levelOf(r.body) };
  }));
  return { base, kind: gitlabKind(user, me.body?.bot === true), name, user, scopes, expiresAt, rotatedAt: null, repos, at: now, by, ...(insecure ? { insecure: true as const } : {}) };
}

/** The self-rotate route of this kind of token: a project or group token rotates through its project or group. */
export function rotatePath(s: Pick<GitlabStatus, 'kind' | 'user'>): string {
  const n = /^(?:project|group)_(\d+)_bot/.exec(s.user)?.[1];
  if (s.kind === 'project' && n) return `/projects/${n}/access_tokens/self/rotate`;
  if (s.kind === 'group' && n) return `/groups/${n}/access_tokens/self/rotate`;
  return '/personal_access_tokens/self/rotate';
}

/** Keeps the daily rotation schedule in step with the connection (none: removed). Best effort, logged. */
async function schedule(deps: Deps, space: string, on: boolean) {
  if (!deps.schedules) return;
  try {
    if (on) await deps.schedules.put(gitlabSchedule(space), ROTATE_CRON, true, JSON.stringify({ space, gitlab: true } satisfies GitlabFire));
    else await deps.schedules.remove(gitlabSchedule(space));
  } catch (e) { logError('gitlab_schedule_failed', { space, on, err: (e as Error)?.name }) }
}

/** « GitLab token to replace » in the space's General room (when it exists): every member sees it. */
async function alertLine(deps: Deps, space: string, code: string) {
  const general = await deps.store.getThread(generalId(space));
  if (!general?.general) return;
  const line: Message = { id: deps.newId(), thread: general.id, author: { kind: 'system', id: 'briefling' }, type: 'text', at: deps.now(), notice: true,
    text: `GitLab token to replace: the hub could not renew it (${code}). A space admin pastes a new one in Settings › Work › GitLab.` };
  const r = await deps.store.upsertMessage(line);
  if (r) await broadcast(deps, space, { v: 2, type: 'event', event: 'message.created', data: r.message });
}

/**
 * The daily check of one space: rotates its token when due. Returns what happened (logged by the fire): `none` (not
 * connected, no expiry, not due), `busy` (another run holds the lock), `rotated`, `unanswered` (lock kept, next run
 * checks first), or the failure code (alert set).
 */
export async function rotateGitlab(deps: Deps, space: string): Promise<string> {
  const f = glFetch(deps);
  const now = deps.now();
  const cur = await gitlabConn(deps, space);
  if (!cur || !rotateDue(cur.status.expiresAt, now)) return 'none';
  if (cur.rotating && now - cur.rotating < ROTATE_LOCK_MS) return 'busy';
  const fail = async (code: string) => {
    const x = await gitlabConn(deps, space);
    if (!x || x.token !== cur.token) return code; // replaced meanwhile: no alert for the old one
    const first = !x.status.alert;
    const { rotating: _, ...rest } = x;
    await deps.store.putItem(space, KIND, { ...rest, version: x.version + 1, status: { ...x.status, alert: { code, at: now } } } as StoredGitlab, x.version);
    if (first) await alertLine(deps, space, code);
    logError('gitlab_rotate_failed', { space, code });
    return code;
  };
  // A lock left by a run that died: it may have died after GitLab rotated (the stored token is then revoked). Never
  // rotate a revoked token again: GitLab would revoke the whole family, the new token included.
  if (cur.rotating) {
    try { await tokenInfo(f, cur, now, ROTATE_CALL_MS); } catch (e) { return fail(e instanceof GitlabError ? e.code : 'gitlab_unreachable'); }
  }
  // The lock: a conditional write, so two runs (a redelivered fire, the standalone tick) never both rotate.
  const locked: StoredGitlab = { ...cur, version: cur.version + 1, rotating: now };
  if (!(await deps.store.putItem(space, KIND, locked, cur.version))) return 'busy';
  let r: Awaited<ReturnType<typeof gitlabApi>>;
  try { r = await gitlabApi(f, cur, rotatePath(cur.status), { method: 'POST', body: { expires_at: isoDay(now + ROTATE_DAYS * DAY) }, ms: ROTATE_CALL_MS }); }
  catch {
    // No answer: GitLab may or may not have rotated. The lock stays: the next run checks the token before anything.
    logError('gitlab_rotate_unanswered', { space });
    return 'unanswered';
  }
  if (!r.ok || typeof r.body?.token !== 'string' || !GITLAB_TOKEN_RE.test(r.body.token)) {
    // Refused (403 = no `api` / `self_rotate` scope, 401 = revoked): the token is unchanged, `fail` releases the lock.
    return fail(r.ok ? 'gitlab_rotate' : r.status === 401 ? 'gitlab_token' : r.status === 403 ? 'gitlab_scope' : 'gitlab_rotate');
  }
  // The new token first, before anything else: the old one no longer works.
  const token: string = r.body.token;
  const expiresAt = dayOf(r.body.expires_at) ?? isoDay(now + ROTATE_DAYS * DAY);
  const fresh = (x: StoredGitlab): StoredGitlab => {
    const { rotating: _, ...rest } = x;
    const { alert: __, ...st } = x.status;
    return { ...rest, version: x.version + 1, token, status: { ...st, expiresAt, rotatedAt: now } };
  };
  if (!(await deps.store.putItem(space, KIND, fresh(locked), locked.version))) {
    // Moved under the lock: a new token pasted by hand wins; anything else, the rotated token must still be kept.
    const x = await gitlabConn(deps, space);
    if (x && x.token !== cur.token) { logError('gitlab_rotate_superseded', { space }); return 'busy'; }
    if (!x || !(await deps.store.putItem(space, KIND, fresh(x), x.version))) { logError('gitlab_rotate_lost', { space }); return 'gitlab_rotate'; }
  }
  log('gitlab_rotated', { space, kind: cur.status.kind, expiresAt });
  return 'rotated';
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(['gitlab.get', 'gitlab.save', 'gitlab.delete'].includes(f.type), 'unknown_type');
  need(str(f.client_id, 64) && typeof f.space === 'string');
  need(await canAdmin(deps, who.id, f.space), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived, 'forbidden');
  const cur = await gitlabConn(deps, f.space);
  const state = (s: GitlabStatus | null) => reply({ v: 2, type: 'gitlab.state', client_id: f.client_id, space: f.space, status: s, anyBase: true });
  if (f.type === 'gitlab.get') return void await state(cur?.status ?? null);
  const locked = !!cur?.rotating && deps.now() - cur.rotating < ROTATE_LOCK_MS;
  if (f.type === 'gitlab.delete') {
    need(!locked, 'gitlab_rotating');
    if (cur) await deps.store.deleteItem(f.space, KIND, ID);
    await deps.store.setSpaceGitlab(f.space, false); // a space driven by its GitLab board is no longer driven (threads kept)
    await dropGitlabBoard(deps, f.space);
    await schedule(deps, f.space, false);
    log('gitlab_disconnected', { space: f.space, by: who.id });
    return void await state(null);
  }
  // gitlab.save
  need(f.token === undefined || (typeof f.token === 'string' && GITLAB_TOKEN_RE.test(f.token.trim())), 'gitlab_token');
  need(f.base === undefined || typeof f.base === 'string', 'bad_frame');
  need(f.insecure === undefined || typeof f.insecure === 'boolean', 'bad_frame');
  need(Array.isArray(f.repos) && f.repos.length <= GITLAB_REPOS_MAX && f.repos.every((r: unknown) => typeof r === 'string' && GITLAB_PATH_RE.test(r)), 'bad_repo');
  need(new Set((f.repos as string[]).map(r => r.toLowerCase())).size === f.repos.length, 'bad_repo');
  const asked = f.base === undefined || f.base === '' ? cur?.base ?? GITLAB_COM : gitlabBase(f.base);
  need(!!asked, 'gitlab_base');
  // Another instance than gitlab.com is named by a global admin (the hub calls that host): a space admin keeps gitlab.com
  // or the instance already chosen. The team hub never calls inside a network (its Lambdas, the cloud metadata endpoint).
  need(!!deps.gitlab?.privateOk || !privateHost(new URL(asked!).hostname), 'gitlab_base');
  need(asked === GITLAB_COM || asked === cur?.base || await deps.store.isAdmin(who.id), 'forbidden');
  // Not checking the certificate (the token readable on the path): a global admin's choice, kept as is otherwise.
  const insecure = f.insecure === undefined ? !!cur?.insecure && cur.base === asked : f.insecure;
  need(!insecure || (!!cur?.insecure && cur.base === asked) || await deps.store.isAdmin(who.id), 'forbidden');
  const pasted = typeof f.token === 'string';
  // The stored token is being rotated: checking it now could hit the revoked one.
  need(pasted || !locked, 'gitlab_rotating');
  const token = pasted ? f.token.trim() : cur && cur.base === asked ? cur.token : null;
  need(!!token, 'gitlab_token'); // first connection, or another instance: its own token
  let status: GitlabStatus;
  try { status = await checkGitlab(glFetch(deps), asked!, token!, f.repos, deps.now(), who.id, insecure); }
  catch (e) {
    if (!(e instanceof GitlabError)) throw e;
    return void await reply({ v: 2, type: 'error', code: e.code, ref: f.client_id, ...(e.detail ? { detail: e.detail } : {}) });
  }
  // The same token: its rotation history and alert stay; a new one starts clean.
  if (!pasted && cur) status = { ...status, rotatedAt: cur.status.rotatedAt ?? null, ...(cur.status.alert ? { alert: cur.status.alert } : {}) };
  const next: StoredGitlab = { id: ID, version: (cur?.version ?? 0) + 1, base: asked!, token: token!, status, ...(insecure ? { insecure: true } : {}) };
  // Conditional: a rotation that started meanwhile wins over a save of the same token (stale); a pasted token replaces it.
  need(await deps.store.putItem(f.space, KIND, next, cur?.version ?? null) || (pasted && await overwrite(deps, f.space, next)), 'stale');
  await deps.store.setSpaceGitlab(f.space, true);
  await schedule(deps, f.space, true);
  await markFirstStep(deps, f.space, 'board'); // « Premiers pas »: suivi de board projets (optional step)
  // Audit trail: who connected what (never the token).
  log('gitlab_connected', { space: f.space, by: who.id, base: asked, insecure, kind: status.kind, scopes: status.scopes, repos: status.repos.map(r => r.path) });
  await state(status);
  // The Board (hub/src/gitlabboard.ts) reads the projects now: a space without a GitHub Project shows it at once.
  if (!space!.github) {
    try { const snap = await refreshGitlabBoard(deps, f.space); if (snap) await broadcast(deps, f.space, { v: 2, type: 'event', event: 'github.updated', data: snap }); }
    catch (e) { logError('gitlab_board_failed', { space: f.space, err: (e as Error)?.name }) }
  }
}

/** A pasted token replaces whatever is stored now (a rotation finishing meanwhile is superseded). */
async function overwrite(deps: Deps, space: string, next: StoredGitlab): Promise<boolean> {
  const x = await gitlabConn(deps, space);
  return deps.store.putItem(space, KIND, { ...next, version: (x?.version ?? 0) + 1 }, x?.version ?? null);
}

export const gitlab: HubModule = { prefix: 'gitlab', human,
  fire: { owns: (e: any) => !!e && e.gitlab === true && typeof e.space === 'string', run: (deps, e: GitlabFire) => rotateGitlab(deps, e.space) } };
