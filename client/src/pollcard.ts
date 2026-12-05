// The « To decide » card in poll mode (protocol/poll.ts): the same points, each option with its live votes (names, an
// « agent » badge on an agent's vote); a lead picks one option per point, votes (and may change it), and closes the
// card with their final choices, which is what wakes the agent. Closed: the final choice ticked, the votes kept.
// Built by cards.ts (decideEl hands it a card whose `ask.poll` is set). Pure rules in client/src/poll.ts.
import type { Message, PublicThread } from '../../protocol/frames.ts';
import { askAnswerText, askAnswered, askStart, type AskPick } from './ask.ts';
import { voteKey } from '../../protocol/poll.ts';
import type { UiKit } from './modules.ts';
import { myPollPicks, pollRows, pollVotePicks, samePicks, voterCount, type PollWho } from './poll.ts';
import { renderMarkdown } from './markdown.ts';

const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

export interface PollCardDeps {
  S: { me: string; askPicks: Map<string, AskPick[]>; askSent: Set<string> };
  who(m: Message): string;
  answeredByEl(ans: Message): HTMLElement;
  /** Neither answered nor waiting: the grey line of cards.ts, with the votes per choice when unfolded. */
  offEl(m: Message, all: Message[], th: PublicThread, votes: (i: number, j: number) => Node | null): HTMLElement;
  richText(text: string, space: string): Node[];
  mdOpts(space: string): { fold: string } | undefined;
  newCid(): string;
}

export function pollCard(kit: UiKit, d: PollCardDeps) {
  const { h, icon, t, tn, render, send, cardBand } = kit;
  const { S } = d;
  const whoEl = (who: PollWho[]) => who.length ? h('span', { class: 'poll-who' },
    h('span', { class: 'poll-n', 'aria-label': tn('poll_votes', who.length) }, String(who.length)),
    ...who.map(w => h('span', { class: `poll-v${w.me ? ' me' : ''}` }, w.name, w.agent ? h('span', { class: 'poll-ag' }, t('poll_agent')) : null))) : null;

  return function pollEl(m: Message, all: Message[], th: PublicThread): HTMLElement {
    const items = m.ask!.items!, poll = m.ask!.poll!, id = m.id;
    const ans = all.find(x => x.type === 'answer' && x.ask?.id === id);
    const live = !ans && !poll.closed && th.pendingAsk === id;
    const agent = m.author.kind === 'agent' ? d.who(m) : cap(th.owner);
    const lead = kit.trusted(th.space);
    const name = (kind: 'human' | 'agent', who: string) => kind === 'agent' ? cap(who) : who === S.me ? t('you_lc') : kit.personName(who) ?? who;
    const rows = pollRows(items, poll.votes, S.me, name);
    if (!ans && !live) return d.offEl(m, all, th, (i, j) => whoEl(rows[i][j]));
    const n = voterCount(poll.votes);
    const sub = live ? t('poll_wait', { agent }) : t('card_by', { agent });
    const intro = m.text.trim() ? h('div', { class: 'q md' }, renderMarkdown(m.text, x => d.richText(x, th.space), d.mdOpts(th.space))) : null;
    const voters = h('div', { class: 'poll-voters' }, poll.voters.length ? t('poll_voters', { agents: poll.voters.map(cap).join(', ') }) : t('poll_voters_leads'),
      ' · ', tn('poll_count', n));
    const head = (it: typeof items[number]) => h('div', { class: 'dq' }, h('span', { class: 'dl' }, it.label), h('span', { class: 'dt' }, it.q));
    const card = (...body: (Node | null)[]) => h('div', { class: `ask k-ask decide poll ${live ? '' : 'done'}`, 'data-k': 'poll-card' },
      cardBand('askCard', t('card_poll'), sub), h('div', { class: 'k-body' }, intro, voters, ...body));
    const box = (on: boolean) => h('span', { class: 'dbox', 'aria-hidden': 'true' }, on ? icon('check', 12) : null);
    const still = (label: string, on: boolean, who: PollWho[], reco = false) => h('div', { class: `dr dk${on ? ' on' : ''}` }, box(on),
      h('span', { class: 'drt' }, label, reco ? h('span', { class: 'reco' }, t('decide_reco')) : null), whoEl(who));

    if (ans) { // closed by a lead: the final choice ticked, every option's votes kept
      const got = askAnswered(items, ans.text);
      return card(h('div', { class: 'dpts' }, ...items.map((it, i) => {
        const free = got[i] && !it.options.includes(got[i]!) ? got[i] : null;
        return h('div', { class: 'dp' }, head(it), h('div', { class: 'dopts' },
          ...it.options.map((o, j) => still(o, got[i] === o, rows[i][j])), free ? still(free, true, []) : null));
      })), d.answeredByEl(ans));
    }
    if (!lead) return card(h('div', { class: 'dpts' }, ...items.map((it, i) => h('div', { class: 'dp' }, head(it),
      h('div', { class: 'dopts' }, ...it.options.map((o, j) => still(o, false, rows[i][j], j === 0)))))),
      h('div', { class: 'ans' }, t('poll_leads_only')));

    const mine = poll.votes[voteKey('human', S.me)];
    const picks = S.askPicks.get(id) ?? myPollPicks(poll.votes, S.me) ?? askStart(items);
    const pick = (i: number, j: number) => { const next = [...picks]; next[i] = { choice: j }; S.askPicks.set(id, next); render(); };
    const vote = pollVotePicks(items, picks), sent = S.askSent.has(id);
    const castVote = () => { if (vote && !samePicks(vote, mine)) send({ type: 'poll.vote', client_id: d.newCid(), thread: th.id, ask_id: id, picks: vote }); };
    const close = () => {
      const text = askAnswerText(items, picks);
      if (!text || S.askSent.has(id)) return;
      S.askSent.add(id);
      send({ type: 'answer', client_id: d.newCid(), thread: th.id, ask_id: id, option: text });
      render();
    };
    return card(h('div', { class: 'dpts' }, ...items.map((it, i) => {
      const p = picks[i] ?? { choice: 0 };
      return h('div', { class: 'dp', role: 'radiogroup', 'aria-label': it.label }, head(it),
        h('div', { class: 'dopts' }, ...it.options.map((o, j) => h('label', { class: `dr ${'choice' in p && p.choice === j ? 'on' : ''}` },
          h('input', { type: 'radio', name: `d-${id}-${i}`, checked: 'choice' in p && p.choice === j, disabled: sent, onchange: () => pick(i, j) }),
          h('span', { class: 'drt' }, o, j === 0 ? h('span', { class: 'reco' }, t('decide_reco')) : null), whoEl(rows[i][j])))));
    })), h('div', { class: 'opts' },
      h('button', { class: 'btn', 'data-k': 'poll-vote', disabled: !vote || sent || samePicks(vote, mine), onclick: castVote }, t(mine ? 'poll_revote' : 'poll_vote')),
      h('button', { class: 'btn pri', 'data-k': 'poll-close', disabled: !vote || sent, onclick: close }, t('poll_close')),
      h('span', { class: 'ans' }, t('poll_note', { agent }))));
  };
}
