// « Call an agent » under a Lounge topic (26 nov. 2026): while no agent was called there, three pills with the
// agents I mentioned last in the space (client/src/recent.ts), completed by the space's other agents. A tap posts
// « @Agent » at once: the agent answers everything above it. The row goes away as soon as an agent was called.
// A module in its own file (rule mwteqht0db76ec3f1d11): main.ts only places `callAgentsEl`.
import type { Message, Person, PublicThread } from '../../protocol/frames.ts';
import { mentionedIds, parseRecent, recentKey } from './recent.ts';
import type { UiKit } from './modules.ts';

export const CALL_MAX = 3;

/** An agent was called in the conversation: an agent wrote there, or a human @mentioned an agent of the space. */
export function agentCalled(msgs: readonly Pick<Message, 'author' | 'text' | 'deleted'>[], agents: Person[]): boolean {
  return msgs.some(m => !m.deleted && (m.author.kind === 'agent' || (m.author.kind === 'human' && mentionedIds(m.text ?? '', agents).length > 0)));
}

/** Agents offered: the recently mentioned ones first (recency order), then the topic's agent, then the others by name. */
export function callPicks(people: Person[], recent: string[], owner: string | null, n = CALL_MAX): Person[] {
  const agents = people.filter(p => p.kind === 'agent' && !p.gone);
  const rank = (p: Person) => { const i = recent.indexOf(p.id); return i >= 0 ? i : p.id === owner ? recent.length : Infinity; };
  return [...agents].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)).slice(0, n);
}

/** Space of one agent and one human, me (the hub's `solo`, hub/src/router.ts): my message wakes the agent without any
 *  mention, so there is nothing to call. */
export function soloSpace(people: Person[], me: string): boolean {
  const live = people.filter(p => !p.gone);
  return live.filter(p => p.kind === 'agent').length === 1 && live.filter(p => p.kind === 'human').every(p => p.id === me);
}

const capName = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The row of buttons, or null: my message would wake no agent (`canWake`: lead, or contributor the hub says may wake),
 *  archived, nothing written yet, or an agent already called. `call` posts the text in the topic. */
export function callAgentsEl(k: UiKit, f: PublicThread, msgs: readonly Message[], canWake: boolean, call: (text: string) => void): HTMLElement | null {
  if (f.kind !== 'topic' || f.general || f.archived || !canWake) return null;
  if (!msgs.some(m => m.author.kind === 'human' && !m.deleted)) return null;
  const people = k.people(f.space), agents = people.filter(p => p.kind === 'agent');
  if (soloSpace(people, k.me()) || agentCalled(msgs, agents)) return null;
  let recent: string[] = [];
  try { recent = parseRecent(localStorage.getItem(recentKey(f.space))); } catch { /* storage off */ }
  const picks = callPicks(people, recent, f.owner);
  if (!picks.length) return null;
  // A pill per agent (30 nov.: avatar, name, presence dot, no « Call » label); the tooltip says its function and
  // what a tap does. On a phone, one line that scrolls sideways (CSS .call-ag).
  return k.h('div', { class: 'call-ag', 'data-k': `call-ag:${f.id}` },
    ...picks.map(p => {
      const name = capName(p.name), tip = k.t('call_agent_tip', { agent: name });
      return k.h('button', { type: 'button', class: 'call-ag-btn', 'data-k': `call-ag:${f.id}:${p.id}`, title: p.role ? `${p.role} · ${tip}` : tip,
        onclick: () => call(`@${name}`) }, k.presenceAvatar(p, f.space), k.h('span', { class: 'call-ag-name' }, name));
    }));
}
