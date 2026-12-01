// Workflow › Agents: why a flow agent gives no answer (docs/design-flow.md § 15), from what the hub already holds: the
// instance's last subscribe (Instance.plugin), the saved version's team, the agent's pilot, the live connections.
import { visibleAgents } from '../../protocol/memory.ts';
import { FLOW_AUTO_SINCE, compareVersions, runsFlow } from '../../protocol/plugin.ts';
import type { FlowVersion, FlowWhy } from '../../protocol/frames.ts';
import { boardDriven, type Deps, type Instance, type Space } from './router.ts';
import { pilotedBy } from './flowhub.ts';

/**
 * One entry per agent of the (board-driven) space whose flow cannot run, first cause found: paused by a permission its
 * ACP bridge refused (the last flow.state's `perm`, with what and the config line to add), out of the saved version's
 * team (piloted agents only), ACP bridge older than BRIDGE_FLOW_SINCE (no flow host), plugin older than FLOW_AUTO_SINCE, unstrikeable (not piloted by briefling), offline. An agent with no
 * instance at all is offline. Agents with no cause are left out (they answer, or will).
 */
export async function flowWhy(deps: Pick<Deps, 'store'>, s: Space, v: FlowVersion | null): Promise<FlowWhy[]> {
  if (!boardDriven(s)) return [];
  const insts = (await deps.store.listInstances()).filter(i => i.spaces.includes(s.id));
  const live = new Set((await deps.store.listSubs(s.id)).filter(x => x.kind === 'instance').map(x => x.principal));
  const pilots = await deps.store.listFlowPilots(s.id);
  const team = v ? new Set(v.team.agents.filter(a => a.roles.length).map(a => a.name)) : null;
  const perms = new Map((await deps.store.listFlowStates(s.id)).filter(x => x.perm && x.paused).map(x => [x.agent, x.perm!]));
  const out: FlowWhy[] = [];
  for (const agent of visibleAgents(s)) {
    // Its bridge refused a permission during a task and paused it: the most useful line, whatever else holds.
    const perm = perms.get(agent);
    if (perm) { out.push({ agent, cause: 'permission', what: perm.what, fix: perm.fix }); continue; }
    // The instance that serves it: a connected one first, then the latest to have reported a plugin.
    const mine = insts.filter(i => i.agents.includes(agent));
    const inst: Instance | undefined = mine.find(i => live.has(i.id)) ?? [...mine].sort((a, b) => (b.plugin?.at ?? 0) - (a.plugin?.at ?? 0))[0];
    const p = inst?.plugin;
    // A saved version reaches its team only: an agent outside it is named only when briefling pilots it (it would
    // otherwise run the flow), the others are not flow agents.
    if (team && !team.has(agent)) { if (inst && pilotedBy(pilots, inst, agent)) out.push({ agent, cause: 'not_team' }); continue; }
    const cause: FlowWhy | null = !inst || !p ? { agent, cause: 'offline' }
      : !runsFlow(p) ? { agent, cause: 'acp', version: p.version } // a bridge older than BRIDGE_FLOW_SINCE
      : p.kind !== 'acp' && compareVersions(p.version, FLOW_AUTO_SINCE) === -1 ? { agent, cause: 'old_plugin', version: p.version }
      : !pilotedBy(pilots, inst, agent) ? { agent, cause: 'unstrikeable' }
      : !live.has(inst.id) ? { agent, cause: 'offline' } : null;
    if (cause) out.push(cause);
  }
  return out;
}
