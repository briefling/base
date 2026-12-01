// Poll mode of the « To decide » card (protocol/poll.ts): what the card shows, pure so the rules are testable. The card
// itself is client/src/pollcard.ts.
import type { AskItem } from '../../protocol/frames.ts';
import { pollTally, voteKey, voterOf, type PollVote } from '../../protocol/poll.ts';
import type { AskPick } from './ask.ts';

/** One voter on an option: display name, agent (badge), me. */
export interface PollWho { key: string; name: string; agent: boolean; me: boolean }
/** Per point, per option: who picked it (oldest vote first). */
export function pollRows(items: readonly AskItem[], votes: Record<string, PollVote> | undefined, me: string, name: (kind: 'human' | 'agent', id: string) => string): PollWho[][][] {
  const mine = voteKey('human', me);
  return pollTally(items, votes).map(pt => pt.map(keys => keys.map(key => {
    const v = voterOf(key);
    return { key, name: name(v.kind, v.id), agent: v.kind === 'agent', me: key === mine };
  })));
}

/** My vote, as the card's picks (null: I have not voted). */
export function myPollPicks(votes: Record<string, PollVote> | undefined, me: string): AskPick[] | null {
  const v = votes?.[voteKey('human', me)];
  return v ? v.picks.map(choice => ({ choice })) : null;
}

/** The picks as a vote (one option index per point), or null while one is an « Other » (a poll vote is an option). */
export function pollVotePicks(items: readonly AskItem[], picks: readonly AskPick[]): number[] | null {
  const out = items.map((_, i) => picks[i] ?? { choice: 0 });
  return out.every(p => 'choice' in p) ? out.map(p => (p as { choice: number }).choice) : null;
}

/** Same picks as my stored vote: the Vote button has nothing to send. */
export const samePicks = (a: readonly number[] | null, v: PollVote | undefined) => !!a && !!v && a.length === v.picks.length && a.every((x, i) => x === v.picks[i]);

/** How many people voted (humans and agents). */
export const voterCount = (votes: Record<string, PollVote> | undefined) => Object.keys(votes ?? {}).length;
