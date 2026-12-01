// Command approvals of an agent, per space (Settings › Agents, space admin only): who answers the exec approval cards
// of a Hermes agent (« Command to approve »). The hub stores and checks the setting and pushes it to the plugin with
// the approvers; the plugin decides on each card (hermes-plugin/briefling/approvals.py). Hermes' hardline blocklist
// always applies first: those commands never reach a card. ACP agents do not use these modes: their bridge refuses
// every permission request of a board task and, in a human's turn, shows a one-shot Approve/Deny card that only a
// trusted human answers (off with BRIEFLING_ACP_APPROVALS=0) (acp-bridge/README.md « One-shot permission cards »); the space's mode is not applied to it.
//   agent       Hermes' smart judge (guardian LLM) approves or denies alone; a command it is unsure of shows the card.
//   always      every card is approved at once (the admin ticked « I accept the risk »).
//   trusted     only a lead (Responsable) answers the card: the default, the behaviour before this setting.
//   contributor a lead or a contributor answers the card.
// An approved-without-a-human card stays in the conversation, marked « auto · set by <admin> ».
export type ApprovalMode = 'agent' | 'always' | 'trusted' | 'contributor';
export const APPROVAL_MODES: readonly ApprovalMode[] = ['agent', 'always', 'trusted', 'contributor'];
export const DEFAULT_APPROVAL_MODE: ApprovalMode = 'trusted';

/** Stored per agent: the mode and who set it (shown on the auto-approved cards). */
export interface AgentApproval { mode: ApprovalMode; by: string; at: number }

/** What the plugin gets per agent of a space (`allowed.approvals`, `subscribed.approvals`): `by` is a display name,
 *  `users` the humans whose click answers a card (empty for an auto mode: leads still answer the cards it shows). */
export interface ApprovalPush { mode: ApprovalMode; by: string; users: string[] }

export const approvalModeOf = (approvals: Record<string, AgentApproval> | undefined, agent: string): ApprovalMode =>
  approvals?.[agent]?.mode ?? DEFAULT_APPROVAL_MODE;

/** Modes that answer a card without a human. */
export const autoApproval = (mode: ApprovalMode) => mode === 'agent' || mode === 'always';

/** The admin's frame: agent -> mode, keys among the space's agents (null if malformed). */
export function approvalsIn(x: unknown, agents: readonly string[]): Record<string, ApprovalMode> | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const out: Record<string, ApprovalMode> = {};
  for (const [a, m] of Object.entries(x)) {
    if (!agents.includes(a) || !APPROVAL_MODES.includes(m as ApprovalMode)) return null;
    out[a] = m as ApprovalMode;
  }
  return out;
}

/**
 * Settings after a save: a changed mode records its author; the default mode is not stored; removed agents lose theirs.
 * `ack`: the admin ticked the risk box, needed when an agent switches to `always` (else null = refused).
 */
export function nextApprovals(cur: Record<string, AgentApproval> | undefined, want: Record<string, ApprovalMode> | null | undefined,
  agents: readonly string[], by: string, at: number, ack: boolean): { approvals: Record<string, AgentApproval>; risk: string[] } | null {
  const out: Record<string, AgentApproval> = {};
  const risk: string[] = [];
  for (const a of agents) {
    const was = cur?.[a];
    const mode = want && a in want ? want[a] : was?.mode ?? DEFAULT_APPROVAL_MODE;
    if (mode === 'always' && was?.mode !== 'always') risk.push(a);
    if (mode === DEFAULT_APPROVAL_MODE) continue;
    out[a] = was?.mode === mode ? was : { mode, by, at };
  }
  if (risk.length && !ack) return null;
  return { approvals: out, risk };
}

/** Who answers a card of `agent`: leads always, contributors too in `contributor` mode. */
export const approversOf = (s: { trusted: string[]; contributors?: string[]; members: string[]; approvals?: Record<string, AgentApproval> }, agent: string): string[] =>
  approvalModeOf(s.approvals, agent) === 'contributor'
    ? [...s.trusted, ...(s.contributors ?? []).filter(c => s.members.includes(c) && !s.trusted.includes(c))]
    : [...s.trusted];

/** The plugin's copy for every agent of the space. */
export function approvalsPush(s: { trusted: string[]; contributors?: string[]; members: string[]; agents?: string[]; defaultAgent?: string;
  names?: Record<string, string>; approvals?: Record<string, AgentApproval> }): Record<string, ApprovalPush> {
  const out: Record<string, ApprovalPush> = {};
  for (const a of s.agents ?? (s.defaultAgent ? [s.defaultAgent] : [])) {
    const x = s.approvals?.[a];
    out[a] = { mode: x?.mode ?? DEFAULT_APPROVAL_MODE, by: x ? s.names?.[x.by] ?? x.by.slice(0, 6) : '', users: approversOf(s, a) };
  }
  return out;
}
