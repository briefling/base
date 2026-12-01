// Board flow, hub side (docs/design-flow.md): the agents' `flow.*` frames (task, done, live state, config status, switch
// by link), the flow editor (`flowcfg.*`), Settings › Driver (`flowpilot.*`), the board page's flow block
// (`flowstate.*`), the config pushed to the flow's agents and the `flow.wake`. Moved out of router.ts as is: the router
// keeps the dispatch (admin gate for `flowcfg.*`/`flowpilot.*`, instance frames outside a turn) and the turn-end delivery.
import { visibleAgents } from '../../protocol/memory.ts';
import { AGENT_CODE_BYTES, AGENT_CODE_RE, AGENT_RE, BUNDLE_SHA_RE, FLOW_HISTORY_MAX, FLOW_KEY_MAX, FLOW_OUTCOMES, FLOW_REF_RE, FLOW_STATUS_ERROR_MAX,
  FLOW_SWITCH_TTL_MS, FLOW_TASKS_SHOWN, NO_UNS_MAX, FLOW_TITLE_MAX, FLOW_TRIGGER_RE, FLOW_WAKE_MS, GIT_SHA_RE, SPACE_ID_RE, type FlowAgentState, type FlowImported,
  type FlowPilot, type FlowTaskRow, type FlowVersion, type FlowVersionMeta, type HubFrame, type Message, type Principal } from '../../protocol/frames.ts';
import { MAX_COLUMN, MAX_STATES, validateFlow, type FlowDef, type FlowState } from '../../protocol/flowcfg.ts';
import { EMPTY_TEAM, bundleFiles, bundleIssues, sameSource, sourceOk, validateTeam, type BundleFile, type BundleTarget, type FlowSource, type FlowTeam } from '../../protocol/flowteam.ts';
import { createHash, randomBytes } from 'node:crypto';
import { parseFlowState } from './flowstate.ts';
import { gitRepos, isGitlabRepo } from './gitlabsource.ts';
import { BOARD_REF_RE } from '../../protocol/flowboard.ts';
import { gitlabDriven } from './gitlabdriver.ts';
import { gitlabRepos } from './gitlabwrites.ts';
import { gitlabConn } from './gitlab.ts';
import { gitlabBoards, gitlabLists } from './gitlabboard.ts';
import { boardSync, type BoardSync } from '../../protocol/boardsync.ts';
import { GITLAB_PATH_RE } from '../../protocol/gitlab.ts';
import { flowCommit, flowGitRead } from './flowgit.ts';
import { DEFAULT_FLOW_VERSION, defaultBundle, defaultFlowDef } from './flowdefault.ts';
import { flowWhy } from './flowwhy.ts';
import { boardSyncAfterSave, lastBoardWrite } from './glboardsync.ts';
import { projectPath } from './ghboardsync.ts';
import { boardDriven, broadcast, cap, codeHash, id, leave, memberSpace, mutateLock, mutateThread, need, publicThread, reposOf, sendOne, str, unarchive,
  type Deps, type GithubJob, type Instance, type Space, type StoredFlowRecord, type StoredPilot, type StoredThread } from './router.ts';
import { log, logError, errOf } from './log.ts';

// ---------------------------------------------------------------- flow (docs/design-flow.md)
// The agent's plugin runs the board rules (unstrikeable's engine, ported) and asks the hub before starting a task: the
// board says what to do, the hub says where (the issue thread) and whether now (one task per agent and space, no turn
// already running there). The hub never holds the agent's GitHub identity.

/** The instance serving `agent` in a board-driven space it belongs to; refused otherwise. */
async function flowSpace(deps: Deps, who: Principal, f: any): Promise<{ space: Space; repo: string; number: number; gitlab: boolean }> {
  need(str(f.client_id, 64) && typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && typeof f.agent === 'string' && AGENT_RE.test(f.agent)
    && typeof f.ref === 'string' && str(f.key, FLOW_KEY_MAX));
  const inst = await deps.store.getInstance(who.id);
  need(!!inst && inst.spaces.includes(f.space) && inst.agents.includes(f.agent), 'forbidden');
  const space = await deps.store.getSpace(f.space); need(!!space && visibleAgents(space).includes(f.agent), 'forbidden');
  need(boardDriven(space!), 'not_board');
  // A GitLab-driven space: `group/sub/project#N` of a connected project (hub/src/flowgitlab.ts); else an attached GitHub repo.
  const gl = gitlabDriven(space!);
  const m = gl ? BOARD_REF_RE.exec(f.ref) : FLOW_REF_RE.exec(f.ref);
  need(!!m && (!gl || GITLAB_PATH_RE.test(m![1])));
  const repos = gl ? await gitlabRepos(deps, space!.id) : reposOf(space!);
  const repo = repos.find(r => r.toLowerCase() === m![1].toLowerCase());
  need(!!repo, 'repo_not_attached');
  return { space: space!, repo: repo!, number: Number(m![2]), gitlab: gl };
}

/** System line in a thread (task start / end), broadcast to the space. */
async function systemLine(deps: Deps, thread: StoredThread, text: string) {
  const line: Message = { id: deps.newId(), thread: thread.id, author: { kind: 'system', id: 'briefling' }, type: 'text', at: deps.now(), text };
  const r = await deps.store.upsertMessage(line);
  if (r) await broadcast(deps, thread.space, { v: 2, type: 'event', event: 'message.created', data: r.message });
}

/**
 * `flow.task`: the issue thread (found by the poller's `ISSUE#` index, else created and bound the same way), the hand on
 * it for the agent, the task recorded on the thread and its coming turn marked as the flow's. A retry of the task it
 * already holds (after `queued`, or a lost answer) is granted again without a second card.
 */
export async function flowTask(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  const { space, repo, number, gitlab } = await flowSpace(deps, who, f);
  need(typeof f.trigger === 'string' && FLOW_TRIGGER_RE.test(f.trigger) && typeof f.title === 'string' && f.title.length <= FLOW_TITLE_MAX);
  // One pilot per agent: only an agent piloted by briefling (switched, or by default with no unstrikeable state on this
  // instance's machine, § 14) starts tasks here (flow.done and flow.state stay open).
  const inst = await deps.store.getInstance(who.id);
  need(pilotedBy(await deps.store.listFlowPilots(space.id), inst!, f.agent), 'not_piloted');
  const agent: string = f.agent, ref = `${repo}#${number}`, title = f.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || ref;
  const key = `${repo}#${number}`;
  const id = (await deps.store.issueThreads(space.id))[key] ?? await deps.store.claimIssueThread(space.id, key, deps.newId());
  const found = await deps.store.getThread(id);
  need(!found || found.space === space.id, 'forbidden');
  const glBase = gitlab ? (await gitlabConn(deps, space.id))?.base ?? 'https://gitlab.com' : '';
  const thread = found ?? await mutateThread(deps, null, { type: 'noop' }, { id, space: space.id, title, owner: agent, kind: 'thread' }, undefined,
    x => ({ ...x, issue: { repo, number, url: gitlab ? `${glBase}/${repo}/-/issues/${number}` : `https://github.com/${repo}/issues/${number}` } }));
  const result = (status: 'started' | 'queued' | 'busy', t?: string) => reply({ v: 2, type: 'flow.result', client_id: f.client_id, status, ...(t ? { thread: t } : {}) });
  if (thread.facts.turnActive) return void await result('queued'); // a human's turn runs there: the task waits for its end
  let busy = false;
  await mutateLock(deps, space.id, agent, l => {
    busy = false;
    if (l.holders.includes(thread.id)) return null;
    if (l.holders.length) { busy = true; return null; } // one task per agent and space
    return { ...l, holders: [thread.id], since: deps.now(), delivered: {} };
  });
  if (busy) return void await result('busy');
  const again = thread.flow?.key === f.key;
  const next = await mutateThread(deps, thread.id, { type: 'noop' }, undefined, undefined, x => ({ ...unarchive(x), owner: agent,
    flow: { agent, ref, key: f.key, trigger: f.trigger, since: again ? x.flow!.since : deps.now(), turn: deps.now() } }));
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
  if (!again) await systemLine(deps, next, `Task ${f.trigger} · ${cap(agent)} · ${ref}`);
  await result('started', next.id);
}

/** Whole numbers of a record (seconds, counters), bounded. */
const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= 1e10;

/**
 * `flow.done`: the task is closed on the plugin's side. The hand goes back (its thread only), the task leaves the thread
 * (if it is still this one) and the record is stored. Idempotent: a replay rewrites the same record, posts no new line.
 */
export async function flowDone(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  const { space, repo, number } = await flowSpace(deps, who, f);
  const r = f.record;
  need(!!r && typeof r === 'object' && FLOW_OUTCOMES.includes(r.outcome) && (r.kind === null || r.kind === undefined || (typeof r.kind === 'string' && /^[a-z0-9_-]{1,40}$/.test(r.kind)))
    && typeof r.trigger === 'string' && FLOW_TRIGGER_RE.test(r.trigger) && count(r.start) && count(r.end) && count(r.retries) && count(r.runs) && count(r.reviews)
    && (r.cost === null || r.cost === undefined || (typeof r.cost === 'number' && Number.isFinite(r.cost) && r.cost >= 0 && r.cost <= 10_000)));
  const agent: string = f.agent, ref = `${repo}#${number}`;
  const id = (await deps.store.issueThreads(space.id))[ref] ?? null;
  const thread = id ? await deps.store.getThread(id) : null;
  const record: StoredFlowRecord = { space: space.id, agent, thread: thread?.id ?? null, ref, key: f.key, at: deps.now(), outcome: r.outcome, kind: r.kind ?? null,
    trigger: r.trigger, start: r.start, end: r.end, retries: r.retries, runs: r.runs, reviews: r.reviews, cost: r.cost ?? null };
  await deps.store.putFlowRecord(record);
  if (thread && thread.space === space.id) {
    const held = thread.flow?.agent === agent && thread.flow.key === f.key;
    if (held) {
      const next = await mutateThread(deps, thread.id, { type: 'noop' }, undefined, undefined, x => { if (x.flow?.key !== f.key) return x; const { flow, ...rest } = x; return rest as StoredThread });
      await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(next) });
      await systemLine(deps, next, `Task ${r.outcome}${r.kind ? ` · ${r.kind}` : ''} · ${cap(agent)}`);
    }
    if (thread.owner === agent) await leave(deps, space, { ...thread, owner: agent }, true);
  }
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: thread?.id ?? '', msg_id: '' });
}

/**
 * Flow editor (admin, checked by the caller): the def is the truth, stored whole per version with its author; the YAML
 * is emitted from it by the client (protocol/flowcfg.ts), never parsed. Same validation as the editor's form, so a
 * crafted frame cannot store what the form would refuse (secrets included).
 */
export async function flowConfig(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>, connId: string) {
  const space = await deps.store.getSpace(f.space);
  need(!!space, 'forbidden');
  // Repos a git source may name: the attached GitHub repos, then the connected GitLab projects (hub/src/gitlabsource.ts).
  const repos = await gitRepos(deps, space!);
  const repoOf = (r: string) => repos.find(x => x.toLowerCase() === r.toLowerCase())!;
  if (f.type === 'flowcfg.head') {
    need(str(f.client_id, 64) && !!f.source && sourceOk(f.source, repos), 'bad_source');
    await runGit(deps, space!, f.source.repo, { kind: 'flowgit', space: f.space, by: who.id, conn: connId, client_id: f.client_id, source: { ...f.source, repo: repoOf(f.source.repo) } });
    return;
  }
  if (f.type === 'flowcfg.boardSync') {
    need(str(f.client_id, 64) && Array.isArray(f.states) && f.states.length <= MAX_STATES && f.states.every((s: any) =>
      s && typeof s === 'object' && str(s.key, FLOW_KEY_MAX) && typeof s.column === 'string' && s.column.length <= MAX_COLUMN));
    const states = (f.states as FlowState[]).map(({ key, column }) => ({ key, column }));
    await reply({ v: 2, type: 'flowcfg.boardSync', client_id: f.client_id, space: f.space, sync: await flowBoardSync(deps, space!, states) });
    return;
  }
  if (f.type === 'flowcfg.get') {
    need(f.version === undefined || (Number.isSafeInteger(f.version) && f.version > 0));
    const history = await deps.store.listFlowVersions(f.space, FLOW_HISTORY_MAX);
    const version = await deps.store.getFlowVersion(f.space, f.version ?? null);
    need(f.version === undefined || !!version, 'not_found');
    // why: the cause for each flow agent that cannot answer (flowwhy.ts), read on the latest version's team.
    const why = await flowWhy(deps, space!, f.version === undefined ? version : await deps.store.getFlowVersion(f.space, null));
    const boardWrite = await lastBoardWrite(deps, space!.id);
    const acp = await acpAgents(deps, space!);
    await reply({ v: 2, type: 'flowcfg', client_id: f.client_id, space: f.space, history, version, status: await deps.store.listFlowStatus(f.space),
      target: await flowTargetOf(deps, space!), agents: visibleAgents(space!), ...(repos.length > reposOf(space!).length ? { sources: repos } : {}), ...(why.length ? { why } : {}), ...(boardWrite ? { boardWrite } : {}),
      ...(acp.length ? { acp } : {}) });
    // Git source: the branch head is read again (the base of the next save), answered with `flowcfg.git`.
    if (f.version === undefined && version?.source && (deps.queueGithub || await isGitlabRepo(deps, space!, version.source.repo)))
      await runGit(deps, space!, version.source.repo, { kind: 'flowgit', space: f.space, by: who.id, conn: connId, client_id: f.client_id });
    return;
  }
  need(Number.isSafeInteger(f.base) && f.base >= 0);
  need(validateFlow(f.def).length === 0, 'bad_flow');
  const def = f.def as FlowDef;
  // No team in the frame (older client): the latest version's, so a save of the flow alone never drops the staff.
  const prev = f.team === undefined || f.source === undefined ? await deps.store.getFlowVersion(f.space, null) : null;
  const team: FlowTeam = f.team !== undefined ? f.team : prev?.team ?? EMPTY_TEAM;
  need(validateTeam(team, def, visibleAgents(space!)).length === 0, 'bad_team');
  need(bundleIssues(bundleFiles(def, team, await flowTargetOf(deps, space!))).length === 0, 'bad_flow');
  const source: FlowSource | null = f.source !== undefined ? f.source : prev?.source ?? null;
  need(sourceOk(source, repos), 'bad_source');
  const latest = (await deps.store.listFlowVersions(f.space, 1))[0]?.version ?? 0;
  need(latest === f.base, 'stale');
  if (source?.readonly) {
    // Read-only git source: nothing written to the repo. The version keeps the team and the flow for briefling; the
    // GitHub Lambda reads the head (FLOWGIT) and pushes the repo's own bundle to the agents.
    const gl = await isGitlabRepo(deps, space!, source.repo);
    need(!!deps.queueGithub || gl, 'github_off');
    const repo = repoOf(source.repo);
    const json = JSON.stringify({ def, team });
    const meta: FlowVersionMeta = { version: f.base + 1, by: who.id, at: deps.now(), sha: createHash('sha256').update(json).digest('hex') };
    need(await deps.store.putFlowVersion(f.space, { ...meta, ...JSON.parse(json), source: { ...source, repo } }), 'stale');
    await reply({ v: 2, type: 'flowcfg.saved', client_id: f.client_id, space: f.space, version: meta });
    await runGit(deps, space!, repo, { kind: 'flowgit', space: f.space, by: who.id, conn: connId, client_id: f.client_id });
    return;
  }
  if (source) {
    // Git source: the GitHub Lambda commits (only the changed files, refused if one changed since `head`), then stores
    // the version and answers this connection (`flowcfg.saved` or `error`).
    need(typeof f.head === 'string' && GIT_SHA_RE.test(f.head));
    const repo = repoOf(source.repo);
    await runGit(deps, space!, repo, { kind: 'flowcommit', space: f.space, by: who.id, conn: connId, client_id: f.client_id, base: f.base, head: f.head, def, team, source: { ...source, repo } });
    return;
  }
  const json = JSON.stringify({ def, team });
  const meta: FlowVersionMeta = { version: f.base + 1, by: who.id, at: deps.now(), sha: createHash('sha256').update(json).digest('hex') };
  need(await deps.store.putFlowVersion(f.space, { ...meta, ...JSON.parse(json) }), 'stale');
  await reply({ v: 2, type: 'flowcfg.saved', client_id: f.client_id, space: f.space, version: meta });
  await pushFlowConfig(deps, space!).catch(e => logError('flow_push_failed', { space: f.space, err: errOf(e) }));
  // The board follows the saved columns (hub/src/glboardsync.ts); a failure there never undoes the save.
  await boardSyncAfterSave(deps, space!, meta.version, who.id, connId, f.client_id).catch(e => logError('gitlab_boardsync_failed', { space: f.space, err: errOf(e) }));
}

/**
 * What saving `states` would change on the space's board (protocol/boardsync.ts), nothing written. Renames are read
 * against the latest saved version, else the default flow on the board's lists (version 0). GitLab: one diff per
 * connected project, from the last good read (never read = nothing). GitHub Project: nothing yet (plan step 3).
 */
export async function flowBoardSync(deps: Pick<Deps, 'store'>, s: Space, states: FlowState[]): Promise<BoardSync> {
  if (s.github) {
    // GitHub Project: its Status options as last polled (none read yet, or no Status field: nothing).
    const cols = boardDriven(s) ? (await deps.store.getGithub(s.id))?.columns : undefined;
    if (!cols) return { projects: [] };
    const prev = (await deps.store.getFlowVersion(s.id, null))?.def.states ?? defaultFlowDef().states;
    return boardSync(states, [{ path: projectPath(s.github), lists: cols }], prev);
  }
  if (!gitlabDriven(s)) return { projects: [] };
  const boards = await gitlabBoards(deps, s.id);
  if (!boards) return { projects: [] };
  const prev = (await deps.store.getFlowVersion(s.id, null))?.def.states ?? defaultFlowDef(await gitlabLists(deps, s.id)).states;
  return boardSync(states, boards, prev);
}

/**
 * A flow git job: queued to the GitHub Lambda when the hub has one (team hub; a GitLab repo needs no App there either),
 * run inline otherwise, which only a GitLab repo can (standalone: no GitHub App). Answers and refusals go to `job.conn`.
 */
async function runGit(deps: Deps, space: Space, repo: string, job: Extract<GithubJob, { kind: 'flowgit' | 'flowcommit' }>) {
  if (deps.queueGithub) return void await deps.queueGithub(job);
  need(await isGitlabRepo(deps, space, repo), 'github_off');
  const r = await (job.kind === 'flowcommit' ? flowCommit(deps, job) : flowGitRead(deps, job)).catch(e => { logError(`gitlab_${job.kind}_failed`, { space: job.space, err: errOf(e) }); return 'failed' });
  log(`gitlab_${job.kind}`, { space: job.space, result: r });
}

/** The engine's department for this space: its id, its GitHub Project (needed to poll), its attached repos. */
export const flowTarget = (s: Space, glRepos: string[] = []): BundleTarget => gitlabDriven(s)
  ? { space: s.id, board: { type: 'gitlab' }, repos: glRepos }
  : { space: s.id, board: s.github?.project ? { owner: s.github.owner, number: s.github.project } : null, repos: reposOf(s) };
/** flowTarget with the GitLab projects of a GitLab-driven space (its repos come from the connection). */
export const flowTargetOf = async (deps: Pick<Deps, 'store'>, s: Space) => flowTarget(s, gitlabDriven(s) ? await gitlabRepos(deps, s.id) : []);
export const bundleSha = (files: BundleFile[]) => createHash('sha256').update(JSON.stringify(files)).digest('hex');

/**
 * Sends the space's latest flow config (docs/design-flow.md § 4.2) to the instances serving one of its staffed agents
 * that are in the space; `onlyConn`: that connection only (an instance connecting). The bundle is built from the
 * stored version and the space's current Project and repos, and checked again (paths, size, credentials) before it
 * leaves: the plugin checks it a third time.
 */
export async function pushFlowConfig(deps: Deps, s: Space, onlyConn?: string) {
  if (s.archived) return;
  const v = await deps.store.getFlowVersion(s.id, null);
  if (!v) return void await pushDefaultConfig(deps, s, onlyConn);
  // The flow's staff, and the agents piloted by default (§ 15): one left out of the team loads it and stays idle,
  // rather than running the default bundle it had before the first save.
  const agents = new Set([...staffed(s, v), ...boardDriven(s) ? await autoAgents(deps, s) : []]);
  if (!agents.size) return;
  // Git source: what the branch head holds (read by the GitHub Lambda), never the editor's copy.
  const git = v.source ? await deps.store.getFlowGit(s.id) : null;
  if (v.source && (!git || git.error || !sameSource(git.source, v.source))) return;
  const files = git ? git.files.map(({ path, text }) => ({ path, text })) : bundleFiles(v.def, v.team, await flowTargetOf(deps, s));
  const bad = bundleIssues(files);
  if (bad.length) { console.error('flow_bundle_refused', s.id, v.version, bad.map(x => `${x.code}:${x.path}`).join(',').slice(0, 200)); return; }
  const frame: HubFrame = { v: 2, type: 'flow.config', space: s.id, version: v.version, sha: bundleSha(files), files, ...(git ? { commit: git.head } : {}) };
  await sendToAgents(deps, s.id, agents, frame, onlyConn);
}

/**
 * No flow saved in the editor (§ 15): the agents piloted by default get the default bundle (hub/src/flowdefault.ts,
 * version 0) with the space's board and repos, so a plugin with no BRIEFLING_FLOW entry has a config to run.
 */
async function pushDefaultConfig(deps: Deps, s: Space, onlyConn?: string) {
  if (!boardDriven(s)) return;
  const agents = await autoAgents(deps, s);
  if (!agents.length) return;
  const target = await flowTargetOf(deps, s);
  // A GitLab board: its lists are the states' columns (flowdefault.ts boardColumns).
  const lists = target.board && 'type' in target.board ? await gitlabLists(deps, s.id) : [];
  const files = defaultBundle(agents, target, lists);
  const bad = bundleIssues(files);
  if (bad.length) { console.error('flow_bundle_refused', s.id, DEFAULT_FLOW_VERSION, bad.map(x => `${x.code}:${x.path}`).join(',').slice(0, 200)); return; }
  await sendToAgents(deps, s.id, new Set(agents), { v: 2, type: 'flow.config', space: s.id, version: DEFAULT_FLOW_VERSION, sha: bundleSha(files), files }, onlyConn);
}
/** The board's lists changed (GitLab pass): the default bundle again, to every agent piloted by default; a flow saved in
 *  the editor (version >= 1) keeps its columns, nothing is sent. The plugin applies a bundle by its sha. */
export async function pushDefaultFlow(deps: Deps, s: Space) {
  if (s.archived || await deps.store.getFlowVersion(s.id, null)) return;
  await pushDefaultConfig(deps, s);
}
/** The space's agents piloted by default (no pilot record, reported with no unstrikeable state). */
export const autoAgents = async (deps: Pick<Deps, 'store'>, s: Space) => (await pilotsOf(deps, s)).filter(p => p.auto).map(p => p.agent);

/** Agents of the version's team with a role and still in the space: the flow's agents. */
const staffed = (s: Space, v: FlowVersion) => new Set(v.team.agents.filter(a => a.roles.length && visibleAgents(s).includes(a.name)).map(a => a.name));

/** Sends `frame` to the instances in the space serving one of `agents` (`onlyConn`: that connection only); how many got it. */
async function sendToAgents(deps: Pick<Deps, 'store' | 'sender'>, space: string, agents: Set<string>, frame: HubFrame, onlyConn?: string): Promise<number> {
  let n = 0;
  for (const sub of await deps.store.listSubs(space)) {
    if (sub.kind !== 'instance' || (onlyConn && sub.connId !== onlyConn)) continue;
    const inst = await deps.store.getInstance(sub.principal);
    if (!inst?.agents.some(a => agents.has(a))) continue;
    const ok = await sendOne(deps, sub.connId, frame);
    if (ok) n++; else if (ok === false) await deps.store.deleteSub(space, sub.connId);
  }
  return n;
}

/**
 * `flow.wake` (docs/design-flow.md § 4.4): « read the board now » to the flow's agents, after briefling changed the board
 * or the poll saw it move. At most one per space per FLOW_WAKE_MS (shared slot in the table: several Lambdas send it).
 * Best effort: a failure is logged, never fails the action that triggered it. Returns whether one was sent.
 */
export async function wakeFlow(deps: Deps, s: Space): Promise<boolean> {
  try {
    if (s.archived || !boardDriven(s)) return false;
    const v = await deps.store.getFlowVersion(s.id, null);
    const agents = v ? staffed(s, v) : new Set(await autoAgents(deps, s)); // no flow saved: the default one's staff
    if (!agents.size || !await deps.store.claimFlowWake(s.id, deps.now(), FLOW_WAKE_MS)) return false;
    return await sendToAgents(deps, s.id, agents, { v: 2, type: 'flow.wake', space: s.id }) > 0;
  } catch (e) {
    logError('flow_wake_failed', { space: s.id, err: errOf(e) });
    return false;
  }
}

/** `synced.flow`: the live states of the space's agents (others, e.g. an agent removed since, are not shown). */
export async function flowStatesOf(deps: Deps, s: Space): Promise<{ flow?: FlowAgentState[] }> {
  const states = (await deps.store.listFlowStates(s.id)).filter(x => visibleAgents(s).includes(x.agent));
  return states.length ? { flow: states } : {};
}

/**
 * `flow.state` from an agent's plugin (§ 4.6): its own agent in a space of its instance, cleaned (flowstate.ts); the
 * task's thread kept only if it is a thread of that space. Stored (last one wins) and broadcast to the space's humans.
 */
export async function flowState(deps: Deps, who: Principal, f: any) {
  need(typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && typeof f.agent === 'string' && AGENT_RE.test(f.agent));
  const report = parseFlowState(f.state);
  need(!!report);
  const inst = await deps.store.getInstance(who.id);
  need(!!inst && inst.spaces.includes(f.space) && inst.agents.includes(f.agent), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && visibleAgents(space).includes(f.agent), 'forbidden');
  const cur = report!.current;
  if (cur?.thread && (await deps.store.getThread(cur.thread))?.space !== space!.id) cur.thread = null;
  const state: FlowAgentState = { agent: f.agent, at: deps.now(), ...report! };
  await deps.store.putFlowState(space!.id, state);
  await broadcast(deps, space!.id, { v: 2, type: 'event', event: 'flowstate.updated', data: { space: space!.id, state } });
}

/**
 * Board page, flow block. `flowstate.get` (any member): the agents' live states and the latest closed tasks.
 * `flowstate.pause` (trusted human, board-driven space, an agent of the space): Pause / Resume sent to the instances
 * serving it (`flow.pause`, the human's name as `by`); `unreached` if none is connected (nothing is stored: the plugin
 * owns the pause, its `flow.state` shows the result).
 */
export async function flowStateFrame(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(id(f.space));
  const space = await memberSpace(deps, who, f.space);
  if (f.type === 'flowstate.get') {
    const { flow } = await flowStatesOf(deps, space);
    const tasks: FlowTaskRow[] = (await deps.store.listFlowRecords(space.id, FLOW_TASKS_SHOWN)).map(r => ({ agent: r.agent, thread: r.thread, ref: r.ref,
      outcome: r.outcome, kind: r.kind, trigger: r.trigger, start: r.start, end: r.end, retries: r.retries, runs: r.runs, reviews: r.reviews, cost: r.cost }));
    await reply({ v: 2, type: 'flowstate', client_id: f.client_id, space: space.id, agents: flow ?? [], tasks });
    return;
  }
  need(typeof f.agent === 'string' && AGENT_RE.test(f.agent) && typeof f.paused === 'boolean');
  need(space.trusted.includes(who.id), 'forbidden'); // stops or restarts an agent's board work
  need(boardDriven(space), 'not_board');
  need(visibleAgents(space).includes(f.agent), 'forbidden');
  const by = space.names?.[who.id] ?? 'a member';
  const n = await sendToAgents(deps, space.id, new Set([f.agent]), { v: 2, type: 'flow.pause', space: space.id, agent: f.agent, paused: f.paused, by });
  need(n > 0, 'unreached');
  await reply({ v: 2, type: 'flowstate.paused', client_id: f.client_id, space: space.id, agent: f.agent, paused: f.paused });
}

// -- Switch by link (docs/design-flow.md § 13): one pilot per agent, chosen by the hub.

// -- Pilot by default (§ 14): an agent its plugin reports with no unstrikeable state on its machine (`subscribe.plugin.
// no_uns`, kept on the instance as `plugin.noUns`) and no pilot record is piloted by briefling, with no link. A record
// always wins: an agent coming from unstrikeable keeps the switch by link (acme/agents: `rnd` and its `seen`).

/** `subscribe.plugin.no_uns` cleaned: agents of that instance, AGENT_RE, at most NO_UNS_MAX, sorted, no duplicate. */
export const noUnsOf = (raw: unknown, agents: readonly string[]): string[] | undefined => Array.isArray(raw)
  ? [...new Set(raw.filter((a): a is string => typeof a === 'string' && AGENT_RE.test(a) && agents.includes(a)))].sort().slice(0, NO_UNS_MAX) : undefined;
/**
 * The no-unstrikeable agents a subscribe reports: its `no_uns` (BRIEFLING_FLOW entries), plus, from a plugin that can
 * run a flow with no settings file (`flow_auto`, § 15), every agent of the instance its `uns` list (the agents with an
 * unstrikeable state file on that machine) does not name. A `uns` that is not a list: no agent added.
 */
export function noUnsReported(p: any, agents: readonly string[]): string[] | undefined {
  const listed = noUnsOf(p?.no_uns, agents);
  if (p?.flow_auto !== true || !Array.isArray(p.uns)) return listed;
  const uns = new Set(p.uns.filter((a: unknown) => typeof a === 'string'));
  return [...new Set([...(listed ?? []), ...agents.filter(a => AGENT_RE.test(a) && !uns.has(a))])].sort().slice(0, NO_UNS_MAX);
}
/** Whether `agent`, served by `inst`, is piloted by briefling: its record says piloted, or it has none and `inst` reported no state. */
/** The space's agents served by an ACP bridge (their last report): ACP gives no cost, the editor offers them task caps only. */
export async function acpAgents(deps: Pick<Deps, 'store'>, s: Space): Promise<string[]> {
  const out = new Set<string>();
  for (const inst of await deps.store.listInstances())
    if (inst.spaces.includes(s.id) && inst.plugin?.kind === 'acp') for (const a of inst.agents) if (visibleAgents(s).includes(a)) out.add(a);
  return [...out].sort();
}
export const pilotedBy = (pilots: StoredPilot[], inst: Instance, agent: string) => {
  const p = pilots.find(x => x.agent === agent);
  return p ? p.state === 'piloted' : !!inst.plugin?.noUns?.includes(agent);
};

const publicPilot = ({ hash: _, ...p }: StoredPilot): FlowPilot => p;
/** The records, plus an `auto` entry for each agent of the space with no record that an instance reports without state. */
async function pilotsOf(deps: Pick<Deps, 'store'>, s: Space): Promise<FlowPilot[]> {
  const records = (await deps.store.listFlowPilots(s.id)).filter(p => visibleAgents(s).includes(p.agent)).map(publicPilot);
  const auto = new Map<string, number>();
  for (const inst of await deps.store.listInstances()) {
    if (!inst.spaces.includes(s.id)) continue;
    for (const a of inst.plugin?.noUns ?? []) if (visibleAgents(s).includes(a) && inst.agents.includes(a) && !records.some(p => p.agent === a))
      auto.set(a, Math.max(auto.get(a) ?? 0, inst.plugin!.at));
  }
  return [...records, ...[...auto].map(([agent, at]): FlowPilot => ({ agent, state: 'piloted', by: 'briefling', at, auto: true }))]
    .sort((a, b) => a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0);
}
/** `flow.pilot` on one instance connection: true or false for each of its agents in the (board-driven) space. */
export async function pushPilots(deps: Deps, s: Space, inst: Instance, connId: string) {
  const pilots = await deps.store.listFlowPilots(s.id);
  for (const a of inst.agents) if (visibleAgents(s).includes(a))
    await deps.sender.send(connId, { v: 2, type: 'flow.pilot', space: s.id, agent: a, piloted: pilotedBy(pilots, inst, a) });
}
/**
 * After a space save: the agents piloted by default (no record) learn it at once, on every connection of their
 * instance in the space: true while the driver is the board, false otherwise. Agents with a record are left alone
 * (their pilot only changes by link or « Back »).
 */
export async function pushAutoPilots(deps: Deps, s: Space) {
  const pilots = await deps.store.listFlowPilots(s.id), board = boardDriven(s) && !s.archived;
  for (const sub of await deps.store.listSubs(s.id)) {
    if (sub.kind !== 'instance') continue;
    const inst = await deps.store.getInstance(sub.principal);
    for (const a of inst?.plugin?.noUns ?? []) if (inst!.agents.includes(a) && visibleAgents(s).includes(a) && !pilots.some(p => p.agent === a))
      if (await sendOne(deps, sub.connId, { v: 2, type: 'flow.pilot', space: s.id, agent: a, piloted: board }) === false) break;
  }
}
export async function pilotsChanged(deps: Deps, s: Space): Promise<FlowPilot[]> {
  const pilots = await pilotsOf(deps, s);
  await broadcast(deps, s.id, { v: 2, type: 'event', event: 'flowpilot.updated', data: { space: s.id, pilots } });
  return pilots;
}

/**
 * Settings › Driver (global admin, checked by the caller). link: one-time code for an agent with a role in the flow
 * team, returned once (a new link replaces a pending one); back: the agent goes back to unstrikeable, or a pending link
 * is cancelled (its instances get `flow.pilot false`, the plugin hands unstrikeable's state file back).
 */
export async function flowPilotFrame(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived, 'forbidden');
  if (f.type === 'flowpilot.get') return void await reply({ v: 2, type: 'flowpilot.list', client_id: f.client_id, space: space!.id, pilots: await pilotsOf(deps, space!) });
  need(typeof f.agent === 'string' && AGENT_RE.test(f.agent) && visibleAgents(space!).includes(f.agent), 'forbidden');
  const cur = (await deps.store.listFlowPilots(space!.id)).find(p => p.agent === f.agent);
  if (f.type === 'flowpilot.link') {
    need(boardDriven(space!), 'not_board');
    const v = await deps.store.getFlowVersion(space!.id, null);
    need(!!v && staffed(space!, v).has(f.agent), 'not_flow_agent');
    need(cur?.state !== 'piloted', 'already_piloted');
    // Piloted by default (no unstrikeable state to import): a pending link would only stop it until redeemed.
    need(!(await pilotsOf(deps, space!)).some(p => p.agent === f.agent && p.auto), 'already_piloted');
    const code = randomBytes(AGENT_CODE_BYTES).toString('base64url'), now = deps.now();
    need(await deps.store.putFlowPilot(space!.id, { agent: f.agent, state: 'pending', by: who.id, at: now, expiresAt: now + FLOW_SWITCH_TTL_MS, hash: codeHash(code) }), 'already_piloted');
    const pilots = await pilotsChanged(deps, space!);
    await reply({ v: 2, type: 'flowpilot.linked', client_id: f.client_id, space: space!.id, agent: f.agent, code, pilots });
    return;
  }
  need(!!cur, 'not_piloted');
  await deps.store.deleteFlowPilot(space!.id, f.agent);
  if (cur!.state === 'piloted') await sendToAgents(deps, space!.id, new Set([f.agent]), { v: 2, type: 'flow.pilot', space: space!.id, agent: f.agent, piloted: false });
  await reply({ v: 2, type: 'flowpilot.list', client_id: f.client_id, space: space!.id, pilots: await pilotsChanged(deps, space!) });
}

const importedOk = (x: any): x is FlowImported => !!x && typeof x === 'object' && count(x.seen) && count(x.refs)
  && typeof x.spent === 'number' && Number.isFinite(x.spent) && x.spent >= 0 && x.spent <= 1e6;

/**
 * `flow.switch`: the agent's plugin redeems the code after importing unstrikeable's state (and pausing it). The code is
 * the gate (single use, bound to space + agent, 24 h); the instance must serve that agent there. A replay of the code
 * that switched it is answered again (lost answer), nothing else is.
 */
export async function flowSwitch(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64) && typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && typeof f.agent === 'string' && AGENT_RE.test(f.agent)
    && typeof f.code === 'string' && AGENT_CODE_RE.test(f.code) && importedOk(f.imported));
  const inst = await deps.store.getInstance(who.id);
  need(!!inst && inst.spaces.includes(f.space) && inst.agents.includes(f.agent), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived && visibleAgents(space).includes(f.agent), 'forbidden');
  need(boardDriven(space!), 'not_board');
  const hash = codeHash(f.code), now = deps.now();
  const cur = (await deps.store.listFlowPilots(space!.id)).find(p => p.agent === f.agent);
  const replay = cur?.state === 'piloted' && cur.hash === hash;
  if (!replay) {
    need(cur?.state === 'pending', 'bad_code');
    const imported: FlowImported = { seen: f.imported.seen, refs: f.imported.refs, spent: Math.round(f.imported.spent * 1e4) / 1e4 };
    need(await deps.store.claimFlowPilot(space!.id, f.agent, hash, now, { agent: f.agent, state: 'piloted', by: cur!.by, at: cur!.at, since: now, imported, hash }), 'bad_code');
  }
  await reply({ v: 2, type: 'flow.switched', client_id: f.client_id, space: space!.id, agent: f.agent });
  if (!replay) await pilotsChanged(deps, space!);
}

/** The plugin's answer to a pushed config, for one of its agents of the space: kept for the editor (last one wins). */
export async function flowConfigStatus(deps: Deps, who: Principal, f: any) {
  need(typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && typeof f.agent === 'string' && AGENT_RE.test(f.agent)
    && Number.isSafeInteger(f.version) && f.version >= 0 && typeof f.sha === 'string' && BUNDLE_SHA_RE.test(f.sha) && typeof f.ok === 'boolean'
    && (f.error === undefined || typeof f.error === 'string') && (f.commit === undefined || (typeof f.commit === 'string' && GIT_SHA_RE.test(f.commit))));
  const inst = await deps.store.getInstance(who.id);
  need(!!inst && inst.spaces.includes(f.space) && inst.agents.includes(f.agent), 'forbidden');
  const space = await deps.store.getSpace(f.space);
  need(!!space && visibleAgents(space).includes(f.agent), 'forbidden');
  const error = f.ok ? undefined : (String(f.error ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, FLOW_STATUS_ERROR_MAX) || 'error');
  await deps.store.putFlowStatus(f.space, { agent: f.agent, version: f.version, sha: f.sha, ok: f.ok, ...(error ? { error } : {}), ...(f.commit ? { commit: f.commit } : {}), at: deps.now() });
}
