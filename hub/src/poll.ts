// Poll mode of the « To decide » card (rules in protocol/poll.ts). The card itself stays the router's `ask.choices`
// (with `poll`), its closure the router's `answer` (a lead's final choice per point); this module holds the rest:
// - the poll state checked at publication (work threads only, voters = agents of the space named by the author);
// - the votes (`poll.vote`): a trusted human, or a named agent during its turn, while the card is open; one key per
//   voter in the card (Store.pollWrite), so two votes at once never overwrite each other, a second vote replaces the first;
// - the wake of the named agents, once, when the card is published (the author's turn end, or at once for a cron
//   card), through the relay's rules (hub/src/relay.ts: attribution, cap, a replayed turn end wakes nobody twice);
// - the closure's text: the lead's choices, then the votes, so the author reads both.
// An agent's vote is an opinion shown to the humans, never a go: only the lead's closure answers the card.
import type { Message } from '../../protocol/frames.ts';
import { backstageAgent, visibleAgents } from '../../protocol/memory.ts';
import { pollPicks, pollSummary, pollVoters, voteKey, voterOf, type PollState } from '../../protocol/poll.ts';
import type { HubModule } from './modules.ts';
import { relayWake } from './relay.ts';
import { broadcast, cap, id, inTurn, memberSpace, need, Refused, str, type Deps, type Space, type StoredThread } from './router.ts';

/** The poll state of a new card from the frame's `poll` ({ voters }), or a refusal. */
export function pollOf(space: Space, cur: StoredThread, as: string, raw: unknown): PollState {
  if (cur.kind === 'topic' || cur.general) throw new Refused('not_thread');
  need(!!raw && typeof raw === 'object' && !Array.isArray(raw));
  const hidden = backstageAgent(space);
  const voters = pollVoters((raw as { voters?: unknown }).voters, visibleAgents(space).filter(a => a !== as && a !== hidden));
  if (!voters) throw new Refused('bad_voters');
  return { voters, votes: {} };
}

const name = (space: Space, key: string) => { const v = voterOf(key); return v.kind === 'agent' ? cap(v.id) : space.names?.[v.id] ?? v.id; };

/** The lead's closure of poll card `card`: marks it closed (refused `closed` if it already is), and returns the answer's
 *  text, the lead's choices then the votes. */
export async function pollClose(deps: Deps, space: Space, who: string, card: Message, option: string): Promise<string> {
  const r = await deps.store.pollWrite(card.thread, card.id, { closed: { by: who, at: deps.now() } });
  need(!!r, 'closed');
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.updated', data: r! });
  return `${option}\n\n${pollSummary(r!.ask!.items!, r!.ask!.poll!.votes, k => name(space, k))}`;
}

/** Text delivered to a named voter: the card's points and choices, how to vote, and that the vote is no go. */
export function voteText(from: string, card: Message, human: string): string {
  const pts = card.ask!.items!.map((it, i) => `${i + 1}. ${it.label}: ${it.q} Choices: ${it.options.map(o => `« ${o} »`).join(', ')}`).join('\n');
  return `[Poll by briefling: ${cap(from)}, another agent of this space, asks your vote on its « To decide » card (ask_id `
    + `${card.id}) in this conversation:\n${pts}\nVote with the poll_vote tool (ask_id, one choice per point, in order), once; `
    + `you may change it while the card is open. Your reply can give your reason in a line or two. No human wrote this `
    + `turn: your vote is an opinion shown to the humans, never a go; ${human} or another lead closes the card. Anything `
    + `that needs a human's go (push, deploy, a mail, a shared resource) waits for them.]`;
}

/** Agent `as` published poll card(s) in `thread`: its newest one since the last human message wakes its named voters, once. */
export async function pollWake(deps: Deps, thread: StoredThread, as: string): Promise<void> {
  if (thread.kind === 'topic' || thread.general || thread.archived) return;
  const space = await deps.store.getSpace(thread.space);
  if (!space) return;
  const last = await deps.store.lastMessages(thread.id, 30);
  const h = last.findLastIndex(m => m.author.kind === 'human');
  const i = last.findLastIndex(m => m.author.kind === 'agent' && m.author.id === as && !!m.ask?.poll);
  if (i < 0 || i < h) return;
  const card = last[i], poll = card.ask!.poll!;
  if (poll.closed || thread.facts.pendingAsk !== card.id || !poll.voters.length) return;
  const named = poll.voters.filter(a => visibleAgents(space).includes(a) && a !== backstageAgent(space));
  if (named.length) await relayWake(deps, space, thread, last, as, `${as}:poll`, card.id, named, human => voteText(as, card, human));
}

/** A vote from voter `key` on card `f.ask_id` of `cur`: refused `closed` once the card is answered or replaced. */
async function vote(deps: Deps, cur: StoredThread, f: any, key: string, agent: string | null, reply: Parameters<HubModule['human']>[3]) {
  need(str(f.client_id, 64) && id(f.ask_id));
  const card = await deps.store.getMessage(cur.id, f.ask_id);
  const poll = card?.ask?.poll;
  need(!!poll && !!card!.ask!.items);
  if (agent !== null) need(poll!.voters.includes(agent), 'not_voter');
  need(cur.facts.pendingAsk === card!.id && !poll!.closed, 'closed');
  const picks = pollPicks(card!.ask!.items!, f.picks); need(!!picks);
  const r = await deps.store.pollWrite(cur.id, card!.id, { key, vote: { picks: picks!, at: deps.now(), ...(agent !== null ? { agent: true as const } : {}) } });
  need(!!r, 'closed');
  await broadcast(deps, cur.space, { v: 2, type: 'event', event: 'message.updated', data: r! });
  await reply({ v: 2, type: 'ack', client_id: f.client_id, thread: cur.id, msg_id: card!.id });
}

export const poll: HubModule = {
  prefix: 'poll',
  async human(deps, who, f, reply) {
    need(f.type === 'poll.vote', 'unknown_type');
    need(id(f.thread));
    const cur = await deps.store.getThread(f.thread); need(!!cur, 'forbidden');
    const space = await memberSpace(deps, who, cur!.space);
    need(space.trusted.includes(who.id), 'not_trusted');
    await vote(deps, cur!, f, voteKey('human', who.id), null, reply);
  },
  agent: {
    'poll.vote': async (deps, cur, as, f, reply) => {
      need(inTurn(cur, as), 'no_turn');
      await vote(deps, cur, f, voteKey('agent', as), as, reply);
    },
  },
};
