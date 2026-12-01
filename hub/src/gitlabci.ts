// CI follow-up on GitLab (GitLab boards plan, step 6; the GitHub one is hub/src/ci.ts). An agent declares the commits
// it pushed to a connected GitLab project (`pushed_commits` -> `ci.watch`, the watch marked `forge: 'gitlab'`); the
// 5-minute GitLab pass (GitHub Lambda schedule on the team hub, a timer on a standalone server) reads the jobs of each
// commit with the space's token (`repository/commits/:sha/statuses`, latest attempt of each job) and settles the watch
// with the same verdicts, pill and red line as GitHub (ci.ts `ciVerdict` / `settle`). Only names, states and the job
// pages on the instance are kept; no log, no trace.
import { CI_NAME_MAX } from '../../protocol/frames.ts';
import { modOn, type Deps, type Space } from './router.ts';
import { gitlabApi, glFetch, gitlabConn, type StoredGitlab } from './gitlab.ts';
import { ciVerdict, drop, settle } from './ci.ts';
import type { CiContext, CiRead } from './forge.ts';

const cut = (x: unknown) => [...String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ')].slice(0, CI_NAME_MAX).join('');
const RUNNING = new Set(['created', 'pending', 'running', 'preparing', 'waiting_for_resource', 'scheduled', 'waiting_for_callback']);

/**
 * GitLab commit statuses (one per job, retried jobs once each) -> contexts, as GitHub check runs. A failed job that
 * may fail (`allow_failure`) is neutral, a manual job not run is skipped: neither blocks, as on GitLab. Pure.
 */
export function mapGitlabStatuses(raw: unknown, base: string): CiContext[] {
  const xs = (Array.isArray(raw) ? raw : []).filter((x: any) => x && typeof x.name === 'string');
  // `all=false` already keeps the latest per name; a second guard keeps the highest id.
  const latest = new Map<string, any>();
  for (const x of xs) { const k = `${x.name}\u0000${x.ref ?? ''}`; if (!latest.has(k) || Number(x.id) > Number(latest.get(k).id)) latest.set(k, x); }
  return [...latest.values()].map((x: any) => {
    const st = String(x.status ?? ''), url = typeof x.target_url === 'string' && x.target_url.startsWith(`${base}/`) && x.target_url.length <= 500 ? x.target_url : '';
    const done = (conclusion: string): CiContext => ({ kind: 'check', name: cut(x.name), state: 'COMPLETED', conclusion, url });
    if (st === 'success') return done('SUCCESS');
    if (st === 'failed') return done(x.allow_failure === true ? 'NEUTRAL' : 'FAILURE');
    if (st === 'canceled') return done('CANCELLED');
    if (st === 'skipped' || st === 'manual') return done('SKIPPED');
    return { kind: 'check', name: cut(x.name), state: RUNNING.has(st) ? 'IN_PROGRESS' : 'QUEUED', conclusion: null, url };
  });
}

/** One commit of a connected project: its jobs, `missing` (unknown commit), or a reason (the token cannot read). Throws on a transient failure. */
export async function readGitlabCi(f: typeof fetch, conn: StoredGitlab, repo: string, sha: string): Promise<CiRead> {
  const r = conn.status.repos.find(x => x.path === repo);
  if (!r) return { reason: 'no_access' };
  const res = await gitlabApi(f, conn, `/projects/${r.id || encodeURIComponent(r.path)}/repository/commits/${sha}/statuses?all=false&per_page=100`);
  if (res.ok) return { contexts: mapGitlabStatuses(res.body, conn.base) };
  if (res.status === 404) return { missing: true };
  if (res.status === 401 || res.status === 403) return { reason: 'no_permission' };
  throw new Error(`gitlab_${res.status}`);
}

/**
 * The GitLab CI pass: every GitLab watch whose space still follows CI and is still connected to that project. Nothing
 * followed = one Query. A transient failure keeps the watch for the next pass (until its deadline).
 */
export async function pollGitlabCi(deps: Deps): Promise<{ open: number; ended: number }> {
  const watches = (await deps.store.listCiWatches()).filter(w => w.forge === 'gitlab');
  if (!watches.length) return { open: 0, ended: 0 };
  const now = deps.now(), f = glFetch(deps);
  const spaces = new Map<string, { s: Space | null; conn: StoredGitlab | null }>();
  let ended = 0;
  for (const w of watches) {
    if (!spaces.has(w.space)) { const s = await deps.store.getSpace(w.space); spaces.set(w.space, { s, conn: s ? await gitlabConn(deps, s.id) : null }); }
    const { s, conn } = spaces.get(w.space)!;
    if (!s || !s.ci || !modOn(s, 'ci') || s.archived || !conn || !conn.status.repos.some(r => r.path === w.repo)) { if (await drop(deps, w)) ended++; continue; }
    let r: CiRead | null = null;
    try { r = await readGitlabCi(f, conn, w.repo, w.sha); } catch (e) { console.error('gitlab_ci_read_failed', w.repo, (e as Error)?.message?.slice(0, 120)); }
    const v = r ? ciVerdict(r, w.since, w.deadline, now) : now >= w.deadline ? { verdict: 'timeout' as const, n: 0, failed: [], passed: 0 } : null;
    if (!v || v.verdict === 'running') continue;
    const page = `${conn.base}/${w.repo}/-/commit/${w.sha}`;
    if (await settle(deps, w, v, page)) ended++;
  }
  return { open: watches.length - ended, ended };
}
