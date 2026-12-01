// Human owner of each agent, per space (Space.agentOwners: agent -> member id): the person to @mention when the agent
// is down or blocked. One human per agent, a member of the space. By default the admin who invited the agent (the
// invitation's `by`, written when the agent joins or is added); a space admin changes it in Settings › Agents
// (space.save). Information only: it grants no right and no go, and the hub notifies nobody on its own. Read through
// `ownersOf`, which drops an owner who left the space or an agent removed from it, whatever path changed the space.
import type { Space, StoredAgentInvite } from './router.ts';

/** Agents of a space: the stored list, else the default agent alone; none for a space created without an agent. */
export const agentsOf = (s: Pick<Space, 'agents' | 'defaultAgent'>): string[] => s.agents ?? (s.defaultAgent ? [s.defaultAgent] : []);
const agentsIn = agentsOf;

/** The space's owners still valid: agent in the space, owner a member. */
export function ownersOf(s: Pick<Space, 'agents' | 'defaultAgent' | 'members' | 'agentOwners'>): Record<string, string> {
  const agents = agentsIn(s);
  return Object.fromEntries(Object.entries(s.agentOwners ?? {}).filter(([a, m]) => agents.includes(a) && s.members.includes(m)));
}

/** The owners of an admin's space.save: keys among `agents`, values among `members`, '' = none (dropped); null if malformed. */
export function ownersIn(x: unknown, agents: string[], members: string[]): Record<string, string> | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const out: Record<string, string> = {};
  for (const [a, m] of Object.entries(x)) {
    if (!agents.includes(a) || typeof m !== 'string') return null;
    if (!m) continue;
    if (!members.includes(m)) return null;
    out[a] = m;
  }
  return out;
}

/** The space with `agent`'s owner set to `by` when it has none yet and `by` is a member (an agent joining or added). */
export function withDefaultOwner(s: Space, agent: string, by: string | undefined): Space {
  if (!by || !s.members.includes(by) || ownersOf(s)[agent]) return s;
  return { ...s, agentOwners: { ...ownersOf(s), [agent]: by } };
}

/** space.save: the agents it adds (or all, at creation) get the saving admin as owner by default, when a member. */
export function defaultOwners(cur: Space | null, agents: string[], members: string[], by: string): Record<string, string> {
  const was = cur ? agentsIn(cur) : [];
  return members.includes(by) ? Object.fromEntries(agents.filter(a => !was.includes(a)).map(a => [a, by])) : {};
}

/**
 * Deliver context (`context.agent_owners`): each agent of the space that has an owner, with the owner's display name,
 * in the space's agent order. Empty when none is set.
 */
export function ownersContext(s: Space, cap: (a: string) => string): { agent: string; owner: string }[] {
  const owners = ownersOf(s);
  return agentsIn(s).filter(a => owners[a]).map(a => ({ agent: cap(a), owner: s.names?.[owners[a]] ?? 'Member' }));
}

/**
 * Backfill of the agents already in a space before owners existed (scripts/agent-owners-backfill.ts): each agent with
 * no owner gets the inviter of its most recent invitation still stored (used first, any state otherwise), when that
 * person is still a member. Pure; an agent with no such invitation stays without owner (the sheet asks for one).
 */
export function planOwners(s: Space, invites: Pick<StoredAgentInvite, 'space' | 'agent' | 'by' | 'at' | 'state'>[]): Record<string, string> {
  const have = ownersOf(s), out: Record<string, string> = {};
  for (const a of agentsIn(s)) {
    if (have[a]) continue;
    const mine = invites.filter(i => i.space === s.id && i.agent === a && s.members.includes(i.by))
      .sort((x, y) => Number(y.state === 'used') - Number(x.state === 'used') || y.at - x.at);
    if (mine[0]) out[a] = mine[0].by;
  }
  return out;
}
