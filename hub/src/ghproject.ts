// GitHub Project of a space (protocol/ghproject.ts; Settings › Work, client/src/ghprojectview.ts). Frames of the space's
// admins (global admin or admin of that space), module `board`:
//   ghproject.get    {space}                 -> ghproject.state (the attached Project and the poller's last read, or null)
//   ghproject.save   {space, owner, number}  -> queued to the GitHub Lambda (the only one holding the App key), which
//                                               checks it on GitHub, writes it, reads it once, then answers ghproject.state
//   ghproject.delete {space}                 -> ghproject.state (null)
// Who: the App is installed per organization, not per space, so the rule of the attached repos applies: a global
// admin attaches any org's Project; a space admin only one of an org a global admin validated
// for this space (`repoOrgs`). What it writes is what `scripts/attach-github.ts` writes: `Space.github = {owner,
// project, repos}` and the space in `INDEX/GITHUB`, the poller's list (hub/src/handlers/github.ts, every 5 min).
// Refusals (`error.code`): forbidden, module_off, bad_project, github_off (no GitHub App on this hub), board_driver
// (detaching the Project of a board-driven space), and from the check: github_not_installed, ghproject_not_found,
// github_permission, github_failed.
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { validProject, type GhProjectState } from '../../protocol/ghproject.ts';
import { canAdmin, isSpaceAdmin, modOn, need, reposOf, str, type Deps, type GithubJob, type Space } from './router.ts';
import { NOT_INSTALLED, type Forge } from './forge.ts';
import { pollSpace } from './githubJobs.ts';
import type { HubModule } from './modules.ts';
import { markFirstStep } from './firststeps.ts';
import { log, logError, errOf } from './log.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
type JobDeps = Deps & { forge: Forge };
type Job = Extract<GithubJob, { kind: 'ghproject' }>;

/** A global admin, or an admin of the space for an organization a global admin validated for it (`repoOrgs`). */
export async function mayAttach(deps: Pick<Deps, 'store'>, who: string, space: Space, owner: string): Promise<boolean> {
  if (await deps.store.isAdmin(who)) return true;
  return isSpaceAdmin(space, who) && (space.repoOrgs ?? []).includes(owner.toLowerCase());
}

/** The attached Project, with the poller's last read when it is of that Project (a replaced one is not shown). */
export async function projectState(deps: Pick<Deps, 'store'>, space: Space): Promise<GhProjectState | null> {
  if (!space.github) return null;
  const { owner, project: number } = space.github;
  const snap = await deps.store.getGithub(space.id);
  const same = !!snap && snap.forge !== 'gitlab' && snap.project.url.toLowerCase().endsWith(`/orgs/${owner.toLowerCase()}/projects/${number}`);
  return { owner, number, ...(same ? { title: snap!.project.title, url: snap!.project.url, at: snap!.at, ...(snap!.error === 'not_installed' ? { error: snap!.error } : {}) } : {}) };
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply, connId: string) {
  need(['ghproject.get', 'ghproject.save', 'ghproject.delete'].includes(f.type), 'unknown_type');
  need(str(f.client_id, 64) && typeof f.space === 'string');
  need(await canAdmin(deps, who.id, f.space), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived, 'forbidden');
  need(modOn(space!, 'board'), 'module_off');
  const state = (project: GhProjectState | null) => reply({ v: 2, type: 'ghproject.state', client_id: f.client_id, space: f.space, project });
  if (f.type === 'ghproject.get') return void await state(await projectState(deps, space!));
  if (f.type === 'ghproject.delete') {
    if (!space!.github) return void await state(null);
    need(await mayAttach(deps, who.id, space!, space!.github.owner), 'forbidden');
    // The external driver reads this Project: without it the space would silently stop being driven.
    need(space!.driver !== 'board', 'board_driver');
    await deps.store.setSpaceGithub(space!.id, null);
    log('ghproject_detached', { space: space!.id, by: who.id, owner: space!.github.owner, number: space!.github.project });
    return void await state(null);
  }
  const owner = typeof f.owner === 'string' ? f.owner.trim().toLowerCase() : '';
  need(validProject(owner, f.number), 'bad_project');
  need(await mayAttach(deps, who.id, space!, owner), 'forbidden');
  need(!!deps.queueGithub, 'github_off');
  await deps.queueGithub!({ kind: 'ghproject', space: space!.id, by: who.id, conn: connId, client_id: f.client_id, owner, number: f.number });
}

const checkCode = (m: string) => m === NOT_INSTALLED ? 'github_not_installed'
  : m === 'github_project_not_found' || /^github_(graphql|404)/.test(m) ? 'ghproject_not_found' : /^github_403/.test(m) ? 'github_permission' : 'github_failed';

/**
 * GitHub Lambda: the rights again (they may have changed since the frame was queued), the Project read with the org's
 * installation (proves the App is installed there and can read it), then written with the space in INDEX/GITHUB and
 * read once by the poller's own function, so the Board fills in now instead of within 5 min. Never retried.
 */
export async function attachProject(deps: JobDeps, job: Job): Promise<string> {
  const fail = async (code: string) => { await deps.sender.send(job.conn, { v: 2, type: 'error', code, ref: job.client_id }); return code; };
  const space = await deps.store.getSpace(job.space);
  if (!space || space.archived || !modOn(space, 'board') || !validProject(job.owner, job.number) || !(await canAdmin(deps, job.by, space))
    || !(await mayAttach(deps, job.by, space, job.owner))) return fail('forbidden');
  let url: string;
  try { url = (await deps.forge.project(job.owner, job.number)).url; }
  catch (e) {
    const m = (e as Error)?.message ?? '';
    console.error('ghproject_check_failed', job.space, job.owner, job.number, m.slice(0, 200));
    return fail(checkCode(m));
  }
  // GitHub's spelling of the org (the field takes any case): the one the repos and the Board links use.
  const owner = /github\.com\/orgs\/([^/]+)\/projects\//i.exec(url)?.[1] ?? job.owner;
  // `github.repos` is the fallback list of repos where issues may be created (the Settings list wins): this org's.
  const repos = reposOf(space).filter(r => r.split('/')[0].toLowerCase() === owner.toLowerCase());
  if (!(await deps.store.setSpaceGithub(space.id, { owner, project: job.number, repos }))) return fail('forbidden');
  await markFirstStep(deps, space.id, 'board'); // « Premiers pas »: suivi de board projets (optional step)
  log('ghproject_attached', { space: space.id, by: job.by, owner, number: job.number });
  try { log('github_poll', { space: space.id, result: await pollSpace(deps, space.id) }); }
  catch (e) { logError('github_poll_failed', { space: space.id, err: errOf(e) }); }
  const fresh = await deps.store.getSpace(space.id);
  await deps.sender.send(job.conn, { v: 2, type: 'ghproject.state', client_id: job.client_id, space: space.id, project: fresh ? await projectState(deps, fresh) : null });
  return 'attached';
}

export const ghproject: HubModule = { module: 'board', prefix: 'ghproject', human };
