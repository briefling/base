import type { SQSEvent } from 'aws-lambda';
import { createAppAuth } from '@octokit/auth-app';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { store, newId, githubSpaces, makeSenderFromEndpoint, queuePush } from '../aws.ts';
import { makeGitHub, makeInstallations } from '../github.ts';
import { NOT_INSTALLED } from '../forge.ts';
import { makeCiReader, pollCi } from '../ci.ts';
import { pollGitlabCi } from '../gitlabci.ts';
import { pollGitlabFlowGit } from '../gitlabsource.ts';
import { detailsPrs, makePrReader } from '../details.ts';
import { memoryPass } from '../router.ts';
import { pollBackground, pollLostTurns } from '../background.ts';
import { log, logError, errOf } from '../log.ts';
import { pollSpace, createIssue, reportIssueFailure, labelIssue, repoLabels, createProposedIssue, createPlanIssues, mergeInfo, mergePr } from '../githubJobs.ts';
import { flowCommit, flowGitRead, refreshFlowGit } from '../flowgit.ts';
import { memoryImport } from '../memimport.ts';
import { radarPassSources } from '../radar.ts';
import { attachProject } from '../ghproject.ts';
import { pollGitlabSpace, pollGitlabSpaces } from '../gitlabboard.ts';
import { gitlabJob } from '../gitlabwrites.ts';
import { gitlabBoardSync } from '../glboardsync.ts';
import { githubBoardSync } from '../ghboardsync.ts';

const sender = makeSenderFromEndpoint(process.env.WS_ENDPOINT!);
const ssm = new SSMClient({});
let auth: ReturnType<typeof createAppAuth> | null = null;
let installations: ReturnType<typeof makeInstallations> | null = null;

/** GitHub App private key in an SSM SecureString. Missing = GitHub integration disabled (no error). */
async function appAuth() {
  if (auth) return auth; // only a key that was found is cached: a key added later is seen without redeploying
  try {
    const p = await ssm.send(new GetParameterCommand({ Name: process.env.GITHUB_KEY_PARAM!, WithDecryption: true }));
    const a = createAppAuth({ appId: process.env.GITHUB_APP_ID!, privateKey: p.Parameter!.Value! });
    installations = makeInstallations(async () => (await a({ type: 'app' })).token);
    auth = a;
  } catch (e) {
    if ((e as Error)?.name !== 'ParameterNotFound') throw e;
  }
  return auth;
}

const deps = async () => {
  const a = await appAuth();
  if (!a || !installations || !process.env.GITHUB_APP_ID) return null;
  const inst = installations;
  // One installation per organization, found from the Project's owner; installation tokens cached by the lib (1 h).
  const gh = makeGitHub(async org => {
    const installationId = await inst.id(org);
    try { return (await a({ type: 'installation', installationId })).token; }
    catch (e) { inst.forget(org); throw e; } // App uninstalled/reinstalled: look the id up again next time
  });
  // CI pass: a token restricted to reading checks and statuses on the followed repos only (design § 3.1), so a bug or an
  // injected repo name reaches nothing else, and that token can neither write nor read code. Cached by the lib per
  // installation + permissions + repos.
  const ci = makeCiReader(async (org, repositoryNames) => {
    const installationId = await inst.id(org);
    try { return (await a({ type: 'installation', installationId, permissions: { checks: 'read', statuses: 'read' }, repositoryNames })).token; }
    catch (e: any) {
      if (e?.status === 404) { inst.forget(org); throw new Error(NOT_INSTALLED); }
      if (e?.status === 422 || e?.status === 403) { console.log('ci_token_refused', e.status, String(e?.message ?? '').slice(0, 160)); throw new Error('no_permission'); } // permission not granted, or a repo outside the installation
      throw e;
    }
  });
  // Thread info panel: same restriction, `pull_requests: read` only (finds a pushed branch's PR and its state).
  const prs = makePrReader(async (org, repositoryNames) => {
    const installationId = await inst.id(org);
    try { return (await a({ type: 'installation', installationId, permissions: { pull_requests: 'read' }, repositoryNames })).token; }
    catch (e: any) {
      if (e?.status === 404) { inst.forget(org); throw new Error(NOT_INSTALLED); }
      if (e?.status === 422 || e?.status === 403) { console.log('prs_token_refused', e.status, String(e?.message ?? '').slice(0, 160)); throw new Error('no_permission'); }
      throw e;
    }
  });
  // Radar pass (bug and security detectors): `contents: read` + `issues: read` on the space's repos only, so an
  // injected repo name or a bug reaches nothing else and the token writes nothing.
  const sources = (repos: string[]) => makeGitHub(async org => {
    const installationId = await inst.id(org);
    const repositoryNames = repos.filter(r => r.split('/')[0].toLowerCase() === org.toLowerCase()).map(r => r.split('/')[1]);
    try { return (await a({ type: 'installation', installationId, permissions: { contents: 'read', issues: 'read' }, repositoryNames })).token; }
    catch (e: any) {
      if (e?.status === 404) { inst.forget(org); throw new Error(NOT_INSTALLED); }
      if (e?.status === 422 || e?.status === 403) { console.log('radar_token_refused', e.status, String(e?.message ?? '').slice(0, 160)); throw new Error('no_permission'); }
      throw e;
    }
  });
  // queuePush: a label sync can make a thread Your turn (needs:human), notified like a turn end.
  return { store, sender, now: () => Date.now(), newId, forge: gh, ci, prs, sources, queuePush };
};

/** Every 5 min (EventBridge). */
export const poll = async () => {
  // Project memory: wakes the memory agent of the spaces whose queue reached a batch threshold (no GitHub involved).
  try { console.log('memory_pass', JSON.stringify(await memoryPass({ store, sender, now: () => Date.now(), newId }))); }
  catch (e) { console.error('memory_pass_failed', (e as Error)?.message?.slice(0, 200)); }
  // Background work whose plugin went silent (container restarted, gateway down): Your turn « background work lost ».
  try { console.log('background_poll', JSON.stringify(await pollBackground({ store, sender, now: () => Date.now(), newId, queuePush }))); }
  catch (e) { console.error('background_poll_failed', (e as Error)?.message?.slice(0, 200)); }
  // Turns whose agent is gone for 10 min (container dead, gateway down): Your turn « turn lost », held messages freed.
  try { console.log('turn_poll', JSON.stringify(await pollLostTurns({ store, sender, now: () => Date.now(), newId, queuePush }))); }
  catch (e) { console.error('turn_poll_failed', (e as Error)?.message?.slice(0, 200)); }
  // Spaces driven by their GitLab board (hub/src/gitlabdriver.ts): the space's own token, no GitHub App needed.
  try { console.log('gitlab_poll', JSON.stringify(await pollGitlabSpaces({ store, sender, now: () => Date.now(), newId, queuePush }))); }
  catch (e) { console.error('gitlab_poll_failed', (e as Error)?.message?.slice(0, 200)); }
  // CI of commits pushed to connected GitLab projects (hub/src/gitlabci.ts): the space's token, whoever is connected.
  try { console.log('gitlab_ci_poll', JSON.stringify(await pollGitlabCi({ store, sender, now: () => Date.now(), newId, queuePush }))); }
  catch (e) { console.error('gitlab_ci_poll_failed', (e as Error)?.message?.slice(0, 200)); }
  // Flow config in a GitLab project (hub/src/gitlabsource.ts): the branch head read with the space's token.
  try { const r = await pollGitlabFlowGit({ store, sender, now: () => Date.now(), newId, queuePush }); if (Object.keys(r).length) console.log('gitlab_flow_git', JSON.stringify(r)); }
  catch (e) { console.error('gitlab_flow_git_failed', (e as Error)?.message?.slice(0, 200)); }
  const d = await deps();
  if (!d) { console.log('github_not_configured'); return; }
  for (const s of await githubSpaces()) {
    try { log('github_poll', { space: s, result: await pollSpace(d, s) }); }
    catch (e) { logError('github_poll_failed', { space: s, err: errOf(e) }); }
    // Flow config on a git source: one read of the branch head; moved = bundle read again and pushed to the agents.
    // Only while someone (human or agent) is connected: an agent connecting later gets the cached bundle.
    try { if ((await store.listSubs(s)).length) log('flow_git', { space: s, result: await refreshFlowGit(d, s) }); }
    catch (e) { logError('flow_git_failed', { space: s, err: errOf(e) }); }
  }
  // CI follow-up: runs whoever is connected, but only reads GitHub while a declared commit is still followed.
  try { console.log('ci_poll', await pollCi(d)); }
  catch (e) { console.error('ci_poll_failed', (e as Error)?.message?.slice(0, 200)); }
};

/** Jobs from the hub (SQS): issue creation, poll now, labels. No automatic retry: a duplicate write is worse than a visible failure. */
export const jobs = async (event: SQSEvent) => {
  const d = await deps();
  for (const rec of event.Records) {
    const job = JSON.parse(rec.body);
    // A thread's job logs its space (hub/src/log.ts), so the space's agent may read it back (logs_read).
    const sp = typeof job.thread === 'string' ? (await store.getThread(job.thread).catch(() => null))?.space : undefined;
    // Switch to the GitLab board driver: the import now (the space's token; no GitHub App needed).
    if (job.kind === 'glpoll') {
      try { log('gitlab_poll', { space: job.space, result: await pollGitlabSpace({ store, sender, now: () => Date.now(), newId, queuePush }, String(job.space), true) }); }
      catch (e) { logError('gitlab_poll_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // GitLab board writes (labels, column, picker, approved issue card, Merge button): the space's token; failures reported inside.
    if (job.kind === 'gllabel' || job.kind === 'gllabels' || job.kind === 'glnewissue' || job.kind === 'glmergeinfo' || job.kind === 'glmerge' || job.kind === 'glassign') {
      try { log(`gitlab_${job.kind}`, { space: sp, thread: job.thread, result: await gitlabJob({ store, sender, now: () => Date.now(), newId, queuePush }, job) }); }
      catch (e) { logError(`gitlab_${job.kind}_failed`, { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    // Flow columns written to the GitLab board after a save (hub/src/glboardsync.ts): the space's token, claimed per version.
    if (job.kind === 'glboardsync') {
      try { log('gitlab_glboardsync', { space: job.space, result: await gitlabBoardSync({ store, sender, now: () => Date.now(), newId, queuePush }, job) }); }
      catch (e) { logError('gitlab_glboardsync_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Flow config and memory import on a GitLab project: the space's token, no GitHub App needed (gitForge picks it).
    if (!d && (job.kind === 'flowcommit' || job.kind === 'flowgit' || job.kind === 'memimport')) {
      const g = { store, sender, now: () => Date.now(), newId, queuePush };
      try { log(`gitlab_${job.kind}`, { space: job.space, result: job.kind === 'memimport' ? await memoryImport(g, job) : job.kind === 'flowcommit' ? await flowCommit(g, job) : await flowGitRead(g, job) }); }
      catch (e) { logError(`gitlab_${job.kind}_failed`, { space: job.space, err: errOf(e) }); }
      continue;
    }
    if (!d) { console.log('github_not_configured'); continue; }
    // Switch to the board driver: poll (= import) now. Same function as the schedule; a failure waits for the next run.
    if (job.kind === 'poll') {
      try { log('github_poll', { space: job.space, result: await pollSpace(d, String(job.space)) }); }
      catch (e) { logError('github_poll_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Flow columns written to the Project's Status options after a save (hub/src/ghboardsync.ts): claimed per version.
    if (job.kind === 'ghboardsync') {
      try { log('github_ghboardsync', { space: job.space, result: await githubBoardSync(d, job) }); }
      catch (e) { logError('github_ghboardsync_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Labels: failures are reported inside (system line / error frame); never thrown, so SQS never redelivers them.
    if (job.kind === 'label' || job.kind === 'labels') {
      try { log(`github_${job.kind}`, { space: sp, thread: job.thread, result: job.kind === 'label' ? await labelIssue(d, job) : await repoLabels(d, job) }); }
      catch (e) { logError(`github_${job.kind}_failed`, { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    // Thread info panel: the PRs of the pushed heads, answered to the connection inside (errors per repo); never retried.
    if (job.kind === 'prs') {
      try { log('github_prs', { space: sp, thread: job.thread, result: await detailsPrs(d, job) }); }
      catch (e) { logError('github_prs_failed', { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    // Merge button: refusals and failures are reported inside (system line / error frame); never retried.
    if (job.kind === 'mergeinfo' || job.kind === 'merge') {
      try { log(`github_${job.kind}`, { space: sp, thread: job.thread, result: job.kind === 'merge' ? await mergePr(d, job) : await mergeInfo(d, job) }); }
      catch (e) { logError(`github_${job.kind}_failed`, { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    // Flow config, git source: refusals and failures are answered to the editor inside; never retried (a commit twice
    // would be a second commit).
    if (job.kind === 'flowcommit' || job.kind === 'flowgit') {
      try { log(`github_${job.kind}`, { space: job.space, result: job.kind === 'flowcommit' ? await flowCommit(d, job) : await flowGitRead(d, job) }); }
      catch (e) { logError(`github_${job.kind}_failed`, { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Memory import: answered to the admin inside (refusals and failures included); never retried. A redelivery would
    // be harmless anyway: entries are written only if absent.
    // Settings › GitHub Project: answered to the admin inside (refusals and failures included); never retried.
    if (job.kind === 'ghproject') {
      try { log('github_ghproject', { space: job.space, result: await attachProject(d, job) }); }
      catch (e) { logError('github_ghproject_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    if (job.kind === 'memimport') {
      try { log('github_memimport', { space: job.space, result: await memoryImport(d, job) }); }
      catch (e) { logError('github_memimport_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Radar pass: sources read, then the pass delivered (once: the hidden topic records it); never retried.
    if (job.kind === 'radarpass') {
      try { log('github_radarpass', { space: job.space, result: await radarPassSources(d, job) }); }
      catch (e) { logError('github_radarpass_failed', { space: job.space, err: errOf(e) }); }
      continue;
    }
    // Approved "Create this issue?" card: failures are shown on the card inside, never retried.
    // Approved board plan: failures are shown on the card inside, retried only by hand.
    if (job.kind === 'newplan') {
      try { log('github_newplan', { space: sp, thread: job.thread, result: await createPlanIssues(d, job) }); }
      catch (e) { logError('github_newplan_failed', { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    if (job.kind === 'newissue') {
      try { log('github_newissue', { space: sp, thread: job.thread, result: await createProposedIssue(d, job) }); }
      catch (e) { logError('github_newissue_failed', { space: sp, thread: job.thread, err: errOf(e) }); }
      continue;
    }
    try { log('github_issue', { space: sp, thread: job.thread, result: await createIssue(d, job) }); }
    catch (e) { logError('github_issue_failed', { space: sp, thread: job.thread, err: errOf(e) }); await reportIssueFailure(d, job.thread, (e as Error)?.message).catch(() => {}); }
  }
};
