// Identity card of an agent in a space (plan « Actions », step 4): free text the agent writes about itself with its
// `agent_card` tool (OS, hardware, what its machine has), so a human or another agent knows whom to call for what.
// One per agent and per space, stored by the hub (hub/src/agentcard.ts, generic space items, kind AGENTCARD). A space
// admin sees it, corrects it or erases it in Settings › Agents; every member sees it on the agent's person card.
// Decoupled from the actions (protocol/frames.ts ActionLock): it grants nothing, the hub never reads it for a gate.
// Never injected into a turn: other agents read it on demand (`agent_card` read). Pure: hub, client and tests.

export const AGENT_CARD_MAX = 1500;   // characters, after cleaning
export const AGENT_CARD_LINES = 30;   // lines, after cleaning

/** The stored card. `id` = the agent. `by` = who wrote the current text (the agent itself, or the admin who corrected it). */
export interface AgentCard { id: string; text: string; at: number; by: string; byKind: 'agent' | 'human'; version: number }

/**
 * The text as stored: control characters dropped (tabs become a space), trailing spaces cut per line, three or more
 * blank lines folded into one, trimmed. `null` = not a string, too long or too many lines once cleaned; '' = erase.
 */
export function cleanCard(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > AGENT_CARD_MAX * 2) return null;
  const text = raw.replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
    .split('\n').map(l => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > AGENT_CARD_MAX || text.split('\n').length > AGENT_CARD_LINES) return null;
  return text;
}
