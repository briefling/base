// Agent capabilities, client rules (plan step 5, Nov 24 2026): the features an agent covers (protocol/agentcaps.ts),
// as rows for Settings › Agents and as the warning shown where an agent is picked (agent in charge, applet runner).
// Nothing announced = « unknown », never a warning. DOM-free, tested in client/test/agentcaps.test.ts.
import { FEATURE_IDS, NEEDS, featuresOf, lacking, type AgentFeature } from '../../protocol/agentcaps.ts';

export interface CapRow { feature: AgentFeature; on: boolean }

/** The rows of the « What it can do here » section; null = capabilities unknown. */
export function capRows(tools: readonly string[] | undefined | null): CapRow[] | null {
  const caps = featuresOf(tools);
  return caps ? FEATURE_IDS.map(feature => ({ feature, on: caps.includes(feature) })) : null;
}

/** What `role` needs that the agent lacks: [] = all there, null = unknown (no warning). */
export const capWarn = (tools: readonly string[] | undefined | null, role: keyof typeof NEEDS): AgentFeature[] | null =>
  lacking(featuresOf(tools), NEEDS[role]);
