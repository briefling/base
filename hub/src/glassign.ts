// « Assign to <agent> » in the header of a GitLab issue thread (plan « Board GitLab piloté par le flow », step 2). The
// assignment is the label `dev:<agent>` the flow and the hub read (plugin `Role.agent_of`, hub `ownerOf`): a trusted
// member picks the agent, the hub writes it with the space's token (hub/src/gitlab.ts), never an agent.
//   assign.set {client_id, thread, agent}  -> job `glassign` (GitHub Lambda on the team hub, inline on standalone)
// The job: the project's labels read; the label of that agent in the form the project already uses (`dev::x` scoped or
// `dev:x`, the scoped one only when the project has scoped `dev::` labels), CREATED on the project when it is missing,
// explicitly (POST labels; the line says so), never by GitLab's silent creation on add; then ONE update that adds it and
// removes every other assignment label (`dev:y` / `dev::y`) of the issue. Idempotent like the other GitLab jobs (SQS
// delivers at least once): the line has the job's id (a redelivery stops on it), the label creation tolerates « already
// exists » (409), the update is absolute (add + remove), so running it twice gives the same issue.
import type { Message, Principal } from '../../protocol/frames.ts';
import { visibleAgents } from '../../protocol/memory.ts';
import type { HubModule } from './modules.ts';
import { broadcast, id, labelTarget, need, str, type Deps, type GithubJob } from './router.ts';
import { gitlabConn } from './gitlab.ts';
import { labelsOf, pollGitlabSpace } from './gitlabboard.ts';
import { boardFollows, boardLabels, call, FAIL_TEXT, fetchOf, pidOf, projectLabels, runGitlab } from './gitlabwrites.ts';
import { wakeFlow } from './flowhub.ts';

type Reply = (f: any) => Promise<boolean>;
type AssignJob = Extract<GithubJob, { kind: 'glassign' }>;
/** The assignment role's prefix: the default flow's `dev` role (`dev:{agent}`, hermes-plugin/briefling/flow/flows/dev.yml). */
export const ASSIGN_PREFIX = 'dev';
/** Its colour on the project when the hub creates the label (the template's `label_colors.dev`). */
export const ASSIGN_COLOR = '#1d76db';
const AGENT_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** `dev:x` or `dev::x` -> x (lower case), else null. */
export function assignedAgent(label: string): string | null {
  const m = new RegExp(`^${ASSIGN_PREFIX}::?([a-z][a-z0-9_-]{0,31})$`, 'i').exec(label);
  return m ? m[1].toLowerCase() : null;
}

/**
 * The label naming `agent` (pure): the project's own when it has one (either form, its exact name), else a new one in
 * the form the project uses: scoped `dev::agent` when it already has scoped `dev::` labels, `dev:agent` otherwise.
 */
export function assignLabel(projectLabels: readonly string[], agent: string): { name: string; create: boolean } {
  const own = projectLabels.find(l => assignedAgent(l) === agent);
  if (own) return { name: own, create: false };
  const scoped = projectLabels.some(l => l.toLowerCase().startsWith(`${ASSIGN_PREFIX}::`) && assignedAgent(l));
  return { name: `${ASSIGN_PREFIX}${scoped ? '::' : ':'}${agent}`, create: true };
}

/** `assign.set`: a trusted member of a board-driven space, a GitLab issue thread, an agent of the space not already the only one assigned. */
async function human(deps: Deps, who: Principal, f: any, _reply: Reply) {
  need(f.type === 'assign.set', 'unknown_type');
  need(str(f.client_id, 64) && id(f.thread) && typeof f.agent === 'string');
  need(AGENT_RE.test(f.agent), 'bad_agent');
  const t = await labelTarget(deps, f.thread, who.id);
  need(typeof t !== 'string', t as string);
  const { thread, space } = t as Exclude<typeof t, string>;
  need(thread.board!.forge === 'gitlab', 'not_gitlab');
  need(visibleAgents(space).includes(f.agent), 'bad_agent');
  const named = thread.board!.labels.map(assignedAgent).filter(Boolean);
  need(!(named.length === 1 && named[0] === f.agent), 'already_done');
  await runGitlab(deps, { kind: 'glassign', id: deps.newId(), thread: thread.id, agent: f.agent, by: who.id });
}

/** `glassign`: the label set (created first when missing), the other assignment removed, a line names the human. Never throws. */
export async function assignGitlab(deps: Deps, job: AssignJob): Promise<'done' | 'failed' | 'duplicate'> {
  const t0 = await deps.store.getThread(job.thread);
  if (!t0) return 'failed';
  if (await deps.store.getMessage(t0.id, job.id)) return 'duplicate';
  const line = async (text: string) => {
    const msg: Message = { id: job.id, thread: t0.id, author: { kind: 'system', id: 'briefling' }, type: 'text', text, at: deps.now() };
    const r = await deps.store.upsertMessage(msg);
    if (r) await broadcast(deps, t0.space, { v: 2, type: 'event', event: 'message.created', data: r.message });
  };
  const who = job.agent[0].toUpperCase() + job.agent.slice(1);
  const t = await labelTarget(deps, job.thread, job.by);
  const conn = await gitlabConn(deps, t0.space);
  if (typeof t === 'string' || !conn || t.thread.board?.forge !== 'gitlab' || !visibleAgents(t.space).includes(job.agent)) {
    await line(`Assigning the issue to ${who} was refused (${typeof t === 'string' ? t : !conn || t.thread.board?.forge !== 'gitlab' ? 'not_gitlab' : 'bad_agent'}).`);
    return 'failed';
  }
  const { thread, space } = t;
  const name = space.names?.[job.by] ?? 'Member';
  const { repo, number } = thread.issue!;
  const f = fetchOf(deps), pid = pidOf(conn, repo)!;
  let next: ReturnType<typeof boardLabels>, label: { name: string; create: boolean };
  try {
    const { lists, labels } = await projectLabels(f, conn, repo);
    label = assignLabel(labels.map(l => l.name), job.agent);
    if (label.create) {
      // Explicit creation (GitLab would create it silently on add, uncoloured and unannounced); 409 = it exists now.
      try { await call(f, conn, `/projects/${pid}/labels`, { method: 'POST', body: { name: label.name, color: ASSIGN_COLOR, description: `Assigned to the agent ${job.agent} (briefling)` } }); }
      catch (e) {
        if ((e as Error)?.message !== 'gitlab') throw e;
        // Refused (a redelivery after the creation, a race): go on only if the project has it now, never let the add create it.
        if (!(await projectLabels(f, conn, repo)).labels.some(l => l.name === label.name)) throw e;
      }
    }
    const others = thread.board!.labels.filter(l => assignedAgent(l) && l !== label.name);
    const body: Record<string, string> = { add_labels: label.name };
    if (others.length) body.remove_labels = others.join(',');
    const issue = await call(f, conn, `/projects/${pid}/issues/${number}`, { method: 'PUT', body });
    const names = labelsOf(issue?.labels).map(l => l.name);
    if (!names.includes(label.name)) throw new Error('gitlab');
    const colours = new Map([...labels.map(l => [l.name, l.color] as const), [label.name, ASSIGN_COLOR.slice(1)]]);
    next = boardLabels(lists, names, colours);
  } catch (e) {
    const m = (e as Error)?.message ?? '';
    console.error('gitlab_assign_failed', job.thread, m.slice(0, 200));
    await line(`Assigning the issue to ${who} failed: ${FAIL_TEXT[m] ?? 'GitLab error'}. Not retried: try again from the thread.`);
    return 'failed';
  }
  await boardFollows(deps, thread, space, next);
  await line(`${name} assigned the issue to ${who} (\`${label.name}\`${label.create ? `, label created on ${repo}` : ''}).`);
  await pollGitlabSpace(deps, space.id, true).catch(e => console.error('gitlab_poll_failed', space.id, (e as Error)?.message?.slice(0, 200)));
  await wakeFlow(deps, space);
  return 'done';
}

export const glassign: HubModule = { module: 'board', prefix: 'assign', human };
