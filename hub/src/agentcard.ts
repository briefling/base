// Identity cards of the agents (protocol/agentcard.ts): one per agent and per space, generic space items of kind
// AGENTCARD (`SPACE#<s>` / `AGENTCARD#<agent>`). The agent writes its own with `agent_card` (agent frame
// `agentcard.write`, during a turn a trusted human started, in the conversation's space only); a space admin corrects or
// erases it (`agentcard.set`, Settings › Agents); every member reads them (`agentcard.list`, the person card). Other
// agents read them on demand (`agentcard.read`, readableSpace's gates, as memory_search): never injected into a turn.
// Changes go to the space as `agentcard.updated`. Grants nothing: no gate reads a card. Plugged in through
// hub/src/modules.ts, no on/off.
import { AGENT_RE, type HubFrame, type Principal } from '../../protocol/frames.ts';
import { cleanCard, type AgentCard } from '../../protocol/agentcard.ts';
import { Refused, agentsOf, broadcast, canAdmin, inTurn, memberSpace, need, readableSpace, str, turnAuthor, type Deps, type Space } from './router.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
const KIND = 'AGENTCARD';

/** The cards of the agents still in the space (a removed agent's card stays stored, unshown, until it comes back). */
export async function cardsOf(deps: Pick<Deps, 'store'>, space: Space): Promise<AgentCard[]> {
  const agents = agentsOf(space);
  return (await deps.store.listItems<AgentCard>(space.id, KIND)).filter(c => agents.includes(c.id)).sort((a, b) => agents.indexOf(a.id) - agents.indexOf(b.id));
}

/** Writes (or erases, text '') `agent`'s card, conditional on its version (3 tries), and tells the space. */
async function write(deps: Deps, space: Space, agent: string, text: string, by: string, byKind: AgentCard['byKind']): Promise<AgentCard | null> {
  for (let i = 0; i < 3; i++) {
    const cur = await deps.store.getItem<AgentCard>(space.id, KIND, agent);
    if (!text) {
      if (cur) await deps.store.deleteItem(space.id, KIND, agent);
      await broadcast(deps, space.id, { v: 2, type: 'event', event: 'agentcard.updated', data: { space: space.id, removed: agent } });
      return null;
    }
    const next: AgentCard = { id: agent, text, at: deps.now(), by, byKind, version: (cur?.version ?? 0) + 1 };
    if (await deps.store.putItem(space.id, KIND, next, cur?.version ?? null)) {
      await broadcast(deps, space.id, { v: 2, type: 'event', event: 'agentcard.updated', data: { space: space.id, card: next } });
      return next;
    }
  }
  throw new Refused('stale');
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(str(f.client_id, 64) && str(f.space, 64), 'bad_frame');
  const space = await memberSpace(deps, who, f.space);
  if (f.type === 'agentcard.list') {
    await reply({ v: 2, type: 'agentcard.list', client_id: f.client_id, space: space.id, cards: await cardsOf(deps, space) });
    return;
  }
  need(f.type === 'agentcard.set', 'unknown_type');
  need(await canAdmin(deps, who.id, space), 'forbidden'); // a space admin corrects or erases it, never a plain member
  need(typeof f.agent === 'string' && agentsOf(space).includes(f.agent), 'bad_agent');
  const text = cleanCard(f.text); need(text !== null, 'too_long');
  await write(deps, space, f.agent, text!, who.id, 'human');
  await reply({ v: 2, type: 'agentcard.list', client_id: f.client_id, space: space.id, cards: await cardsOf(deps, space) });
}

export const agentcard: HubModule = {
  prefix: 'agentcard',
  human,
  agent: {
    /** Its own card, in the conversation's space, during a turn a trusted human started (guest included: it is its own). */
    'agentcard.write': async (deps, cur, as, f, reply) => {
      need(str(f.client_id, 64), 'bad_frame');
      need(inTurn(cur, as), 'no_turn');
      const space = await deps.store.getSpace(cur.space); need(!!space && !space.archived && agentsOf(space).includes(as), 'forbidden');
      need(!!(await turnAuthor(deps, space!, cur)), 'no_turn');
      const text = cleanCard(f.text); need(text !== null, 'too_long');
      const card = await write(deps, space!, as, text!, as, 'agent');
      await reply({ v: 2, type: 'agentcard.result', client_id: f.client_id, space: space!.id, cards: card ? [card] : [] });
    },
    /** Every card of the space, or one agent's (`agent`); another space it serves with `space` (readableSpace). */
    'agentcard.read': async (deps, cur, as, f, reply, inst) => {
      need(str(f.client_id, 64) && (f.agent === undefined || (typeof f.agent === 'string' && AGENT_RE.test(f.agent))) && (f.space === undefined || str(f.space, 64)), 'bad_frame');
      const space = await readableSpace(deps, inst, cur, as, f.space);
      const cards = (await cardsOf(deps, space)).filter(c => f.agent === undefined || c.id === f.agent);
      await reply({ v: 2, type: 'agentcard.result', client_id: f.client_id, space: space.id, cards });
    },
  },
};
