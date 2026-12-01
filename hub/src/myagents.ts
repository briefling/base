// « My agents » (plan « Plateforme publique », step 4). An agent belongs to the account that brought it in: its
// invitation's sender, recorded when its plugin joins (AGENT#<agent>/OWNER + USER#<owner>/AGENT#<agent>, Store
// claimAgent). Its name stays its id on the whole platform (Space.agents, instances, mentions, plugin and bridge): one
// owner per name, so a name another account owns gets neither a link nor a place in a space (agent.invite, space.save).
// Only the owner lends it to another space they are a member of: added at once when they administer it, else a request
// one of its admins accepts or refuses (Settings › Agents). A space admin removes it whenever they want (agent.remove),
// the owner too (withdraw); the owner leaving the space takes it out. Who may wake it stays the space's leads. The record
// goes with the agent's access (out of its last space). A module without on/off, plugged in through hub/src/modules.ts.
import { AGENT_ASK_TTL_MS, AGENT_RE, type AgentAsk, type HubFrame, type MyAgent, type Principal } from '../../protocol/frames.ts';
import { mayAttach } from './accounts.ts';
import { agentsOf } from './agentowners.ts';
import { MAX_SPACE_AGENTS, addAgent, removeAgent } from './agents.ts';
import { markFirstStep } from './firststeps.ts';
import type { HubModule } from './modules.ts';
import { liveInstances } from './platform.ts';
import { Refused, afterSpaceChange, canAdmin, isSpaceAdmin, need, str, type Deps, type Space } from './router.ts';

type Reply = (f: HubFrame) => Promise<boolean>;

/** May `who` bring `agent` into a space? Its owner on record; an agent from before « My agents » (no record until the
 *  migration) follows the earlier rule (hub/src/accounts.ts mayAttach). The global admin is checked by the caller. */
export async function mayBring(deps: Pick<Deps, 'store'>, spaces: Space[], who: string, agent: string): Promise<boolean> {
  const owner = await deps.store.getAgentOwner(agent);
  return owner ? owner === who : mayAttach(spaces, who, agent);
}

/** After a space.save that removed members: the agents they own leave with them, and their pending requests too. A
 *  board-driven space keeps its last agent (`last_agent`, logged). Returns the space as it is now. */
export async function ownersLeft(deps: Deps, cur: Space, next: Space): Promise<Space> {
  const left = cur.members.filter(m => !next.members.includes(m));
  if (!left.length) return next;
  let s = next;
  for (const a of agentsOf(next)) {
    const owner = await deps.store.getAgentOwner(a);
    if (!owner || !left.includes(owner)) continue;
    try { s = (await removeAgent(deps, s.id, a)).next }
    catch (e) { if (!(e instanceof Refused)) throw e; console.log('owner_left_agent_kept', JSON.stringify({ space: s.id, agent: a, code: e.code })) }
  }
  for (const k of await deps.store.listAgentAsks(s.id)) if (left.includes(k.by)) await deps.store.takeAgentAsk(s.id, k.agent, k.by);
  return s;
}

const live = (deps: Deps, k: AgentAsk) => deps.now() < k.at + AGENT_ASK_TTL_MS;

/** A space's requests still valid: not expired, their sender still a member and still the agent's owner. */
async function asksOf(deps: Deps, s: Space): Promise<AgentAsk[]> {
  const out: AgentAsk[] = [];
  for (const k of await deps.store.listAgentAsks(s.id))
    if (live(deps, k) && s.members.includes(k.by) && !agentsOf(s).includes(k.agent) && await deps.store.getAgentOwner(k.agent) === k.by) out.push(k);
  return out.sort((a, b) => a.at - b.at);
}

/** My agents, the spaces each one works in, my pending requests; and the spaces I may lend them to. */
async function view(deps: Deps, who: string) {
  const spaces = (await deps.store.listSpaces()).filter(s => !s.archived);
  const instances = await deps.store.listInstances(), subscribed = await liveInstances(deps, instances);
  const mine = spaces.filter(s => s.members.includes(who));
  const asks = (await Promise.all(mine.map(s => deps.store.listAgentAsks(s.id)))).flat().filter(k => k.by === who && live(deps, k));
  const agents: MyAgent[] = (await deps.store.ownedAgents(who)).map(({ agent, at }) => ({ agent, at,
    connected: instances.some(i => i.agents.includes(agent) && subscribed.has(i.id)), // subscribed now, not « once » (connectedAt)
    spaces: spaces.filter(s => agentsOf(s).includes(agent)).map(s => ({ id: s.id, name: s.name ?? s.id })),
    asked: asks.filter(k => k.agent === agent && !mine.find(s => s.id === k.space && agentsOf(s).includes(agent)))
      .map(k => ({ space: k.space, name: mine.find(s => s.id === k.space)?.name ?? k.space, at: k.at })) }));
  return { agents, spaces: mine.map(s => ({ id: s.id, name: s.name ?? s.id, admin: isSpaceAdmin(s, who) })).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Puts the agent into the space for its owner `by` (their lend as an admin, or an admin's « Accept »). */
async function attach(deps: Deps, space: string, agent: string, by: string): Promise<void> {
  const next = await addAgent(deps, space, agent, by);
  await afterSpaceChange(deps, next, await deps.store.listInstances());
  await markFirstStep(deps, next.id, 'agent');
}

const served = async (deps: Deps, agent: string) => (await deps.store.listInstances()).some(i => i.agents.includes(agent));

export const myAgents: HubModule = {
  prefix: 'myagents',
  async human(deps: Deps, who: Principal, f: any, reply: Reply) {
    need(str(f.client_id, 64));
    const answer = async (result?: 'added' | 'asked' | 'removed' | 'cancelled') =>
      void await reply({ v: 2, type: 'myagents', client_id: f.client_id, ...(await view(deps, who.id)), ...(result ? { result } : {}) });
    if (f.type === 'myagents.list') return answer();
    need(typeof f.space === 'string' && str(f.space, 64), 'bad_frame');
    const space = await deps.store.getSpace(f.space);
    need(!!space && !space.archived, 'forbidden');
    if (f.type === 'myagents.asks' || f.type === 'myagents.answer') {
      // The space's admins (or a global admin) answer; the owner's rights are checked again at acceptance.
      need(await canAdmin(deps, who.id, space), 'forbidden'); // a global admin: only as a member (hub/src/platform.ts)
      if (f.type === 'myagents.answer') {
        need(typeof f.agent === 'string' && AGENT_RE.test(f.agent) && typeof f.ok === 'boolean', 'bad_frame');
        const k = (await asksOf(deps, space!)).find(x => x.agent === f.agent);
        need(!!k && await deps.store.takeAgentAsk(space!.id, k.agent, k.by), 'not_found');
        if (f.ok) {
          need(await served(deps, k!.agent), 'no_access');
          await attach(deps, space!.id, k!.agent, k!.by);
        }
        console.log('agent_ask_answered', JSON.stringify({ space: space!.id, agent: k!.agent, owner: k!.by, by: who.id, ok: f.ok }));
      }
      const now = await deps.store.getSpace(space!.id);
      return void await reply({ v: 2, type: 'myagents.asks', client_id: f.client_id, space: space!.id, asks: await asksOf(deps, now!) });
    }
    // lend / withdraw: the agent's owner only, never on another account's agent (global admin included: Settings).
    need(typeof f.agent === 'string' && AGENT_RE.test(f.agent), 'bad_agent');
    need(await deps.store.getAgentOwner(f.agent) === who.id, 'forbidden');
    const inSpace = agentsOf(space!).includes(f.agent);
    if (f.type === 'myagents.withdraw') {
      if (inSpace) { await removeAgent(deps, space!.id, f.agent); return answer('removed') }
      need(await deps.store.takeAgentAsk(space!.id, f.agent, who.id), 'not_found');
      return answer('cancelled');
    }
    need(f.type === 'myagents.lend', 'unknown_type');
    need(space!.members.includes(who.id), 'forbidden'); // only into a space I am a member of
    if (inSpace) return answer('added');
    need(await served(deps, f.agent), 'no_access');
    need(agentsOf(space!).length < MAX_SPACE_AGENTS, 'too_many_agents');
    if (isSpaceAdmin(space, who.id)) { await attach(deps, space!.id, f.agent, who.id); return answer('added') }
    await deps.store.putAgentAsk({ space: space!.id, agent: f.agent, by: who.id, at: deps.now() });
    console.log('agent_ask', JSON.stringify({ space: space!.id, agent: f.agent, by: who.id }));
    return answer('asked');
  },
};
