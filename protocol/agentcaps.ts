// What each agent can do in briefling: the Hermes
// plugin and the ACP bridge announce the names of the briefling tools they give their agent at every connection
// (`subscribe.plugin.tools` / `subscribe.bridge.tools`, their code is the source of truth). The hub keeps the list on
// the instance (`AgentPlugin.tools`, admins see it whole in Settings › Agents) and sends in presence only the features
// it covers (`Presence.caps`). Nothing announced (a plugin or bridge older than this) = « capabilities unknown », never
// « missing »: the client then warns nothing. Pure helpers shared by the hub and the client.

/** A feature of briefling and the tools an agent needs for it (all of them). Order = the order shown. */
export const AGENT_FEATURES = {
  cards: ['propose_thread', 'ask_choices', 'propose_plan', 'turn_outcome'],
  reading: ['space_threads', 'thread_read'],
  memory: ['memory_search', 'memory_propose'],
  applets: ['applet_propose', 'applet_list'],
  reminders: ['reminder_propose'],
  mails: ['mail_import', 'exchange_read', 'exchange_summary'],
  board: ['board_status', 'board_move', 'board_comment'],
  preview: ['preview_share'],
  voice: ['voice_open'],
  secrets: ['secret_totp'],
  elevation: ['request_elevation'],
} as const satisfies Record<string, readonly string[]>;
export type AgentFeature = keyof typeof AGENT_FEATURES;
export const FEATURE_IDS = Object.keys(AGENT_FEATURES) as AgentFeature[];
export const isAgentFeature = (x: unknown): x is AgentFeature => typeof x === 'string' && x in AGENT_FEATURES;

/** What a role needs. The agent in charge guides newcomers (welcome topic) and may offer the « Point d'équipe »;
 *  an applet's runner reads the space and ends its run. */
export const NEEDS = {
  default: ['cards', 'reading', 'reminders', 'applets'],
  applet: ['cards', 'reading'],
} as const satisfies Record<string, readonly AgentFeature[]>;

/** A tool name as the hub accepts it in a report (the plugin's and bridge's names: lower snake case). */
export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const TOOLS_MAX = 120;

/** The hub at subscribe: the reported list cleaned (valid names, no duplicates, sorted, capped); undefined = not reported. */
export function toolsReported(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && TOOL_NAME_RE.test(x)))].sort().slice(0, TOOLS_MAX);
}

/** The features a tool list covers, in order; null = nothing announced (unknown). */
export function featuresOf(tools: readonly string[] | undefined | null): AgentFeature[] | null {
  if (!tools) return null;
  const has = new Set(tools);
  return FEATURE_IDS.filter(f => AGENT_FEATURES[f].every(t => has.has(t)));
}

/** The features of `need` an agent lacks; null = unknown (nothing announced: no warning). */
export function lacking(caps: readonly AgentFeature[] | undefined | null, need: readonly AgentFeature[]): AgentFeature[] | null {
  if (!caps) return null;
  return need.filter(f => !caps.includes(f));
}
