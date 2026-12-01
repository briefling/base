// Skills of a space (protocol/skills.ts), hub side: stored as generic space items (`SPACE#<s>` / `SKILL#<id>`, one item
// per version), the agents' reads (`skill.read`, the same gates as memory_read) and proposals (`skill.propose`, the
// same turn gate as memory_propose, always for a human: a skill is a procedure agents follow, like a rule), the
// humans' frames (`skill.list`, `skill.decide`) and the index every turn carries (turnMemory, router). Changes go to the
// space as `skill.updated`. Plugged in through hub/src/modules.ts, no on/off.
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { agentReviews, canReview, decide, emptyVocab, memoryChunks, type MemoryMode } from '../../protocol/memory.ts';
import { SKILL_LIVE_MAX, SKILL_NAME_RE, SKILL_PENDING_MAX, agentSkill, publishedSkill, reviewedSkillStatus, skillNeedsTrust, skillProposalIn, skillIndex, type Lesson, type SpaceSkill } from '../../protocol/skills.ts';
import { Refused, broadcast, id, inTurn, memberSpace, need, readableSpace, str, turnAuthor, type Deps, type Instance, type Space, type StoredThread } from './router.ts';
import { memoryAgentOf, memoryMode, memoryTopicSpace, memoryTopicTurn, wakeMemoryAgent } from './memory.ts';
import { memoryTags } from './tags.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
export const SKILL_KIND = 'SKILL';
export const LESSON_KIND = 'LESSON';
export const listLessons = (deps: Pick<Deps, 'store'>, space: string) => deps.store.listItems<Lesson>(space, LESSON_KIND);

/** turn_outcome done's `learned` (cleaned by the caller): kept for the memory agent's next review pass, which it may wake. */
export async function addLesson(deps: Deps, space: Space, t: StoredThread, by: string, text: string): Promise<void> {
  const lesson: Lesson = { id: deps.newId(), space: space.id, thread: t.id, title: t.title, agent: t.owner, by, text, at: deps.now(), status: 'queued', version: 1 };
  if (!(await deps.store.putItem(space.id, LESSON_KIND, lesson, null))) return;
  console.log('lesson_added', JSON.stringify({ space: space.id, thread: t.id, agent: t.owner, id: lesson.id, chars: text.length }));
  await wakeMemoryAgent(deps, space, false).catch(e => console.error('memory_wake_failed', (e as Error)?.message?.slice(0, 200)));
}

/** The memory agent closes a lesson (memory_review with its id): approve = put into a skill, reject = nothing reusable. */
export async function reviewLesson(deps: Deps, space: Space, as: string, f: any, reply: Reply): Promise<boolean> {
  const l = (await listLessons(deps, space.id)).find(x => x.id === f.id);
  if (!l) return false;
  need(l.status === 'queued', 'not_found');
  const next: Lesson = { ...l, status: f.verdict === 'approve' ? 'used' : 'dropped', review: { agent: as, why: f.why.trim(), at: deps.now() }, version: l.version + 1 };
  need(await deps.store.putItem(space.id, LESSON_KIND, next, l.version), 'stale');
  console.log('lesson_review', JSON.stringify({ space: space.id, id: l.id, status: next.status, by: as }));
  await reply({ v: 2, type: 'memory.reviewed', client_id: f.client_id, id: next.id, status: next.status === 'used' ? 'published' : 'rejected' });
  return true;
}

export const listSkills = (deps: Pick<Deps, 'store'>, space: string) => deps.store.listItems<SpaceSkill>(space, SKILL_KIND);
/** The index of a turn (the caller applies the memory's turn gate: hub/src/memory.ts turnMemory). */
export const turnSkills = async (deps: Pick<Deps, 'store'>, space: string) => skillIndex(await listSkills(deps, space));

/** One line per skill use by an agent (CloudWatch Logs Insights: `filter @message like 'skill_use'`). Never the text. */
const logSkillUse = (x: { op: 'read' | 'list' | 'propose'; space: string; agent: string; thread: string } & Record<string, unknown>) =>
  console.log('skill_use', JSON.stringify(x));

/**
 * `skill_read`: one published skill whole (`name`), or the index of all of them (no name). Same gates as memory_read:
 * a running turn of this agent started by a trusted human; another space only if the instance and the agent serve it
 * and that human is a member of it; the memory agent in its hidden topic reads its own space.
 */
async function skillRead(deps: Deps, cur: StoredThread, as: string, f: any, reply: Reply, inst: Instance) {
  need(str(f.client_id, 64) && (f.space === undefined || id(f.space)) && (f.name === undefined || (typeof f.name === 'string' && SKILL_NAME_RE.test(f.name))), 'bad_frame');
  const space = await memoryTopicSpace(deps, cur, as, f.space) ?? await readableSpace(deps, inst, cur, as, f.space);
  const all = await listSkills(deps, space.id);
  if (f.name !== undefined) {
    const s = publishedSkill(all, f.name); need(!!s, 'not_found');
    logSkillUse({ op: 'read', space: space.id, agent: as, thread: cur.id, name: s!.name });
    await reply({ v: 2, type: 'skill.result', client_id: f.client_id, space: space.id, skills: [agentSkill(s!)] });
    return;
  }
  const live = all.filter(s => s.status === 'published').sort((a, b) => a.name < b.name ? -1 : 1);
  logSkillUse({ op: 'list', space: space.id, agent: as, thread: cur.id, n: live.length });
  await reply({ v: 2, type: 'skill.result', client_id: f.client_id, space: space.id, skills: [], index: live.map(s => ({ name: s.name, description: s.description, ...(s.tags?.length ? { tags: s.tags } : {}) })) });
}

/**
 * `skill_propose`: a new skill, or a new version of a published one (same name): never a direct write, it waits for a
 * human in the Skills tab. Same turn gate as memory_propose (the conversation's space only). Tags go through the
 * memory's vocabulary (one tag list per space).
 */
async function skillPropose(deps: Deps, cur: StoredThread, as: string, f: any, reply: Reply) {
  need(str(f.client_id, 64), 'bad_frame');
  const p = skillProposalIn(f); need(!!p, 'bad_frame');
  need(inTurn(cur, as), 'no_turn');
  need(!cur.access, 'private'); // a private conversation stays out of the space's skills (hub/src/access.ts)
  const space = await deps.store.getSpace(cur.space); need(!!space && !space.archived, 'forbidden');
  // The memory agent's pass (« move to a skill », a lesson): attributed to the pass's human, the wake message is not stored.
  const pass = await memoryTopicTurn(deps, cur, as);
  const by = pass?.by ?? await turnAuthor(deps, space!, cur); need(!!by, 'no_turn');
  const [all, mem, vocab] = await Promise.all([listSkills(deps, space!.id), deps.store.listMemory(space!.id), deps.store.getMemoryVocab(space!.id)]);
  need(all.filter(s => s.status === 'published' || s.status === 'pending').length < SKILL_LIVE_MAX, 'skills_full');
  need(all.filter(s => s.status === 'pending').length < SKILL_PENDING_MAX, 'queue_full');
  const tags = p!.tags.length ? memoryTags(space!, p!.tags, mem, vocab ?? emptyVocab(space!.id)) : [];
  const old = publishedSkill(all, p!.name);
  // Agent and agentAuto modes: the memory agent checks it first (duplicates, format, size), never its own proposal.
  const queued = agentReviews(memoryMode(space!)) && as !== memoryAgentOf(space!);
  // agentAuto (decision of Nov 25 2026): the memory agent's update of a published skill, in its pass, is published at
  // once (the old version archived, restorable); a new skill always waits for a lead.
  const auto = !!pass && !!old && memoryMode(space!) === 'agentAuto';
  const skill: SpaceSkill = { id: deps.newId(), space: space!.id, name: p!.name, description: p!.description, text: p!.text, ...(tags.length ? { tags } : {}),
    sources: p!.sources, author: as, thread: cur.id, by: by!, at: deps.now(), status: auto ? 'published' : 'pending', ...(old ? { replaces: old.id } : {}),
    ...(queued ? { gate: 'queued' as const } : {}), version: 1 };
  need(await deps.store.putItem(space!.id, SKILL_KIND, skill, null), 'stale');
  logSkillUse({ op: 'propose', space: space!.id, agent: as, thread: cur.id, id: skill.id, name: skill.name, update: !!old, chars: skill.text.length });
  await broadcast(deps, space!.id, { v: 2, type: 'event', event: 'skill.updated', data: skill });
  await reply({ v: 2, type: 'skill.proposed', client_id: f.client_id, id: skill.id, name: skill.name, status: skill.status, ...(old ? { update: true } : {}) });
  if (auto) {
    const gone: SpaceSkill = { ...old!, status: 'archived', supersededBy: skill.id, version: old!.version + 1 };
    if (!(await save(deps, space!.id, gone, old!.version))) console.error('skill_archive_stale', JSON.stringify({ space: space!.id, id: old!.id }));
  }
  if (queued) await wakeMemoryAgent(deps, space!, false).catch(e => console.error('memory_wake_failed', (e as Error)?.message?.slice(0, 200)));
}

/**
 * The memory agent's verdict on a queued skill (`memory_review` with the skill's id, its review pass; the caller checked
 * the pass's gates). reviewedSkillStatus decides; an update published at once archives the version it replaced, still
 * the published one (else a lead decides: the skill changed meanwhile).
 */
export async function reviewSkill(deps: Deps, space: Space, mode: MemoryMode, as: string, f: any, reply: Reply) {
  const all = await listSkills(deps, space.id);
  const s = all.find(x => x.id === f.id);
  need(!!s && s.status === 'pending' && s.gate === 'queued' && s.author !== as, 'not_found');
  const other = publishedSkill(all, s!.name);
  let status = reviewedSkillStatus(mode, s!, f.verdict);
  if (status === 'published' && other?.id !== s!.replaces) status = 'pending';
  const at = deps.now();
  // No `decided`: that is a human's; the review says the memory agent did it (like an entry in agentAuto).
  const next: SpaceSkill = { ...s!, status, gate: f.verdict === 'human' ? 'human' : 'agent', review: { agent: as, verdict: f.verdict, why: f.why.trim(), at }, version: s!.version + 1 };
  need(await save(deps, space.id, next, s!.version), 'stale');
  console.log('skill_review', JSON.stringify({ space: space.id, id: next.id, name: next.name, verdict: f.verdict, status, by: as }));
  await reply({ v: 2, type: 'memory.reviewed', client_id: f.client_id, id: next.id, status });
  if (status === 'published' && other) {
    const gone: SpaceSkill = { ...other, status: 'archived', supersededBy: next.id, version: other.version + 1 };
    if (!(await save(deps, space.id, gone, other.version))) console.error('skill_archive_stale', JSON.stringify({ space: space.id, id: other.id }));
  }
}

/** Writes `next` over `cur` (version-guarded) and tells the space; false = changed meanwhile. */
async function save(deps: Deps, space: string, next: SpaceSkill, expected: number | null): Promise<boolean> {
  if (!(await deps.store.putItem(space, SKILL_KIND, next, expected))) return false;
  await broadcast(deps, space, { v: 2, type: 'event', event: 'skill.updated', data: next });
  return true;
}

/**
 * Skills tab (humans): any member lists (every version, chunked like the memory); reviewers approve or reject a
 * proposal (canReview, the memory's roles); a trusted human archives, restores, and approves an update. Publishing a
 * version (approve or restore) archives the published version of the same name, linked to it (`supersededBy`).
 */
async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(id(f.space), 'bad_frame');
  const space = await memberSpace(deps, who, f.space);
  const trusted = space.trusted.includes(who.id), review = canReview(memoryMode(space), true, trusted);
  if (f.type === 'skill.list') {
    const all = (await listSkills(deps, space.id)).sort((a, b) => b.at - a.at);
    const [first, ...rest] = memoryChunks(all);
    await reply({ v: 2, type: 'skills', space: space.id, skills: first, review, trusted, more: rest.length > 0 });
    for (const [i, chunk] of rest.entries()) await reply({ v: 2, type: 'skills.entries', space: space.id, skills: chunk, more: i < rest.length - 1 });
    return;
  }
  need(f.type === 'skill.decide', 'unknown_type');
  need(str(f.client_id, 64) && id(f.id) && Number.isSafeInteger(f.version) && ['approve', 'reject', 'archive', 'restore'].includes(f.action), 'bad_frame');
  const all = await listSkills(deps, space.id);
  const cur = all.find(s => s.id === f.id); need(!!cur, 'not_found');
  const other = publishedSkill(all, cur!.name);
  const publishes = f.action === 'approve' || f.action === 'restore';
  // An approval that would replace a published version needs a trusted human, whatever `replaces` said at proposal time.
  need(skillNeedsTrust(f.action, { replaces: cur!.replaces ?? (publishes && other && other.id !== cur!.id ? other.id : undefined) }) ? trusted : review, 'forbidden');
  need(cur!.version === f.version, 'stale');
  const status = decide(cur!.status, f.action); need(!!status, 'bad_action');
  if (status === 'published') need(all.filter(s => s.status === 'published').length < SKILL_LIVE_MAX || (!!other && other.id !== cur!.id), 'skills_full');
  const { supersededBy: _gone, ...base } = cur!;
  const next: SpaceSkill = { ...(f.action === 'restore' ? base : cur!), status: status!, decided: { by: who.id, at: deps.now(), action: f.action }, version: cur!.version + 1 };
  need(await save(deps, space.id, next, cur!.version), 'stale');
  console.log('skill_decide', JSON.stringify({ space: space.id, id: next.id, name: next.name, action: f.action, by: who.id }));
  await reply({ v: 2, type: 'skill.entry', client_id: f.client_id, skill: next });
  // One published version per name: the one it replaces is archived (restorable), linked to it.
  if (status === 'published' && other && other.id !== next.id) {
    const gone: SpaceSkill = { ...other, status: 'archived', supersededBy: next.id, decided: { by: who.id, at: deps.now(), action: 'archive' }, version: other.version + 1 };
    if (!(await save(deps, space.id, gone, other.version))) console.error('skill_archive_stale', JSON.stringify({ space: space.id, id: other.id }));
  }
}

export const skills: HubModule = {
  prefix: 'skill',
  human: async (deps, who, f, reply) => {
    if (f.type !== 'skill.list' && f.type !== 'skill.decide') throw new Refused('unknown_type');
    return await human(deps, who, f, reply);
  },
  agent: {
    'skill.read': skillRead,
    'skill.propose': skillPropose,
  },
};
