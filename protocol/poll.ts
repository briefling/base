// Poll mode of the « To decide » card (`ask.choices` with `poll`, agent tool `ask_choices` mode 'poll'). Same card,
// same points: every trusted human of the space and every agent the author named in `voters` votes once per point and
// may change their vote while the card is open; the votes show live with their names. A lead closes the card with
// their final choice per point (the `answer` frame, as for a plain card): that closure, not any vote, is the answer
// that wakes the author. An agent's vote is an opinion (data), never a go. Work threads only (not a Lounge topic, not
// the General feed). Pure rules here; the hub side in hub/src/poll.ts, the card in client/src/cards.ts.
import type { AskItem } from './frames.ts';

/** Agents an author may name as voters. Each one woken costs a turn and counts against the relay cap (protocol/relay.ts). */
export const POLL_VOTERS_MAX = 5;

/** One person's vote: per point, the index of the option picked. `agent`: cast by an agent (shown with a badge, never a go). */
export interface PollVote { picks: number[]; at: number; agent?: true }
/** State of a poll, stored inside the card (`Message.ask.poll`). `votes`: one entry per voter, keyed by `voteKey`, so two
 *  votes at once are two writes of two keys. `closed`: set by the lead's closure (the card then takes no more votes). */
export interface PollState { voters: string[]; votes: Record<string, PollVote>; closed?: { by: string; at: number } }

/** Key of a voter in `votes`: humans and agents are separate namespaces (an agent's name never collides with a human id). */
export const voteKey = (kind: 'human' | 'agent', id: string) => `${kind === 'agent' ? 'a' : 'h'}:${id}`;
export const voterOf = (key: string): { kind: 'human' | 'agent'; id: string } => ({ kind: key.startsWith('a:') ? 'agent' : 'human', id: key.slice(2) });

/** Index of `pick` in `options`: an index, the option's exact text, or the same text trimmed and case-insensitive. */
function optionIndex(options: readonly string[], pick: unknown): number {
  if (typeof pick === 'number') return Number.isInteger(pick) && pick >= 0 && pick < options.length ? pick : -1;
  if (typeof pick !== 'string' || !pick.trim()) return -1;
  const exact = options.indexOf(pick);
  if (exact >= 0) return exact;
  const norm = (s: string) => s.trim().toLocaleLowerCase();
  return options.findIndex(o => norm(o) === norm(pick));
}

/** The picks of a vote frame (one per point, in order: an option's index or its text), or null when one matches no option. */
export function pollPicks(items: readonly AskItem[], raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length !== items.length) return null;
  const out = items.map((it, i) => optionIndex(it.options, raw[i]));
  return out.every(i => i >= 0) ? out : null;
}

/** Voters named by the author: trimmed, lower-cased, unique, among `allowed` (the space's agents, author excluded). Null when one is not. */
export function pollVoters(raw: unknown, allowed: readonly string[]): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > POLL_VOTERS_MAX) return null;
  const out: string[] = [];
  for (const v of raw) {
    const a = typeof v === 'string' ? v.trim().replace(/^@/, '').toLowerCase() : '';
    if (!a || !allowed.includes(a)) return null;
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

/** Per point, per option, the voter keys that picked it, oldest vote first. */
export function pollTally(items: readonly AskItem[], votes: Record<string, PollVote> | undefined): string[][][] {
  const out = items.map(it => it.options.map(() => [] as string[]));
  const sorted = Object.entries(votes ?? {}).sort((a, b) => a[1].at - b[1].at);
  for (const [key, v] of sorted) v.picks.forEach((p, i) => { out[i]?.[p]?.push(key); });
  return out;
}

/** The votes as read by the author with the lead's closure (appended to the answer text, after a blank line): one line per
 *  point, never starting with « label → » so the card's reading of the answer (askAnswered) ignores it. */
export function pollSummary(items: readonly AskItem[], votes: Record<string, PollVote> | undefined, name: (key: string) => string): string {
  const tally = pollTally(items, votes);
  if (!Object.keys(votes ?? {}).length) return 'Votes: none.';
  const lines = items.map((it, i) => {
    const parts = it.options.map((o, j) => ({ o, who: tally[i][j] })).filter(x => x.who.length)
      .map(x => `${x.o} ${x.who.length} (${x.who.map(k => voterOf(k).kind === 'agent' ? `${name(k)}, agent` : name(k)).join('; ')})`);
    return `- ${it.label}: ${parts.join(' · ') || 'no vote'}`;
  });
  return ['Votes (an agent\'s vote is an opinion, not a go):', ...lines].join('\n');
}
