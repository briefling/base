// Identity cards of the agents (protocol/agentcard.ts): what each agent wrote about its machine (OS, hardware) with its
// `agent_card` tool. Shown on the agent's person card (every member) and in Settings › Agents, where a space admin
// corrects or erases it (`agentcard.set`, saved on its own, outside the space form). Loaded once per space on first
// need (`agentcard.list`), then kept current by `agentcard.updated`.
import type { HubFrame } from '../../protocol/frames.ts';
import { AGENT_CARD_LINES, AGENT_CARD_MAX, type AgentCard } from '../../protocol/agentcard.ts';
import type { UiKit } from './modules.ts';

export interface AgentCardsModule {
  /** The card block of an agent on its person card (null: no card, or not loaded yet: loading starts). */
  personEl(space: string, agent: string): HTMLElement | null;
  /** Settings › Agents, an agent's sheet: its card, editable by the admin viewing it. */
  settingsEl(space: string, agent: string): HTMLElement;
  /** The agent's card text (null: none, or not loaded yet: loading starts). */
  cardText(space: string, agent: string): string | null;
  /** `agentcard.updated` / an `agentcard.list` answer: true = handled (the caller renders). */
  frame(f: HubFrame): boolean;
}

export function agentCardsModule(k: UiKit, cap: (agent: string) => string): AgentCardsModule {
  const { h, t, render, request, errText, since, personName } = k;
  const by = new Map<string, Map<string, AgentCard>>();   // space -> agent -> card
  const asked = new Set<string>();                         // spaces whose list was asked (once per tab)
  let edit: { space: string; agent: string; text: string } | null = null;
  let busy = '', msg: { space: string; agent: string; text: string } | null = null;

  const put = (space: string, cards: AgentCard[]) => { by.set(space, new Map(cards.map(c => [c.id, c]))); };
  function load(space: string) {
    if (asked.has(space)) return;
    asked.add(space);
    void request({ type: 'agentcard.list', space }).then(f => {
      if (f?.type === 'agentcard.list') { put(space, f.cards); render(); } else asked.delete(space); // retried at the next need
    });
  }
  const cardOf = (space: string, agent: string) => { const m = by.get(space); if (!m) load(space); return m?.get(agent); };
  const meta = (c: AgentCard) => c.byKind === 'agent' ? t('idc_by_agent', { when: since(c.at) })
    : t('idc_by_admin', { who: personName(c.by) ?? c.by.slice(0, 6), when: since(c.at) });

  function personEl(space: string, agent: string) {
    const c = cardOf(space, agent);
    if (!c) return null;
    return h('div', { class: 'idc-pc', 'data-k': 'pc-idcard' },
      h('div', { class: 'pc-h label' }, t('idc_title')),
      h('div', { class: 'idc-text' }, c.text),
      h('div', { class: 'idc-meta' }, meta(c)));
  }

  async function save(space: string, agent: string, text: string) {
    busy = `${space}/${agent}`; msg = null; render();
    const f = await request({ type: 'agentcard.set', space, agent, text }, undefined, true);
    busy = '';
    if (f?.type === 'agentcard.list') { put(space, f.cards); edit = null; }
    else msg = { space, agent, text: f?.type !== 'error' ? t('idc_timeout') : f.code === 'too_long' ? t('idc_too_long') : errText(f.code) };
    render();
  }

  function area(space: string, agent: string) {
    const el = h('textarea', { class: 'idc-edit', rows: 5, maxlength: AGENT_CARD_MAX * 2, 'data-draft': `idc-edit-${agent}`, 'data-k': `idc-edit-${agent}`,
      'aria-label': t('idc_of', { name: cap(agent) }), placeholder: t('idc_ph'),
      oninput: (e: Event) => { edit = { space, agent, text: (e.target as HTMLTextAreaElement).value }; render(); } }) as HTMLTextAreaElement;
    el.value = edit!.text;
    return el;
  }

  function row(space: string, agent: string) {
    const c = by.get(space)?.get(agent), mine = `${space}/${agent}`, editing = edit?.space === space && edit.agent === agent;
    const err = msg?.space === space && msg.agent === agent ? h('div', { class: 'err sp-err', role: 'alert' }, msg.text) : null;
    if (editing) {
      const n = edit!.text.trim().length, lines = edit!.text.trim().split('\n').length, over = n > AGENT_CARD_MAX || lines > AGENT_CARD_LINES;
      return h('div', { class: 'idc-row open', 'data-k': `idc-${agent}` },
        h('div', { class: 'idc-who' }, cap(agent)),
        area(space, agent),
        h('div', { class: 'idc-acts' },
          h('span', { class: `idc-count ${over ? 'over' : ''}` }, `${n} / ${AGENT_CARD_MAX}`),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => { edit = null; msg = null; render(); } }, t('cancel')),
          h('button', { class: 'btn', type: 'button', 'data-k': `idc-save-${agent}`, disabled: !!busy || over || edit!.text.trim() === (c?.text ?? ''),
            onclick: () => void save(space, agent, edit!.text) }, t('save'))),
        err);
    }
    return h('div', { class: 'idc-row', 'data-k': `idc-${agent}` },
      c ? h('div', { class: 'idc-text' }, c.text) : h('div', { class: 'idc-none' }, t('idc_none')),
      c ? h('div', { class: 'idc-meta' }, meta(c)) : null,
      h('div', { class: 'idc-acts' },
        h('button', { class: 'btn ghost', type: 'button', 'data-k': `idc-fix-${agent}`, disabled: !!busy,
          onclick: () => { edit = { space, agent, text: c?.text ?? '' }; msg = null; render(); } }, t(c ? 'idc_fix' : 'idc_write')),
        c ? h('button', { class: 'btn ghost', type: 'button', 'data-k': `idc-erase-${agent}`, disabled: busy === mine,
          onclick: () => { if (confirm(t('idc_erase_confirm', { name: cap(agent) }))) void save(space, agent, ''); } }, t('idc_erase')) : null),
      err);
  }

  function settingsEl(space: string, agent: string) {
    if (!by.has(space)) load(space);
    return h('div', { class: 'idc-block', 'data-k': 'sp-idcards', title: t('idc_hint') },
      by.has(space) ? row(space, agent) : h('div', { class: 'sp-hint' }, t('loading')));
  }

  function frame(f: HubFrame) {
    if (f.type !== 'event' || f.event !== 'agentcard.updated') return false;
    const m = by.get(f.data.space);
    if (!m) return true; // never loaded here: the first need reads the whole list
    if (f.data.card) m.set(f.data.card.id, f.data.card);
    if (f.data.removed) m.delete(f.data.removed);
    return true;
  }
  const cardText = (space: string, agent: string) => cardOf(space, agent)?.text ?? null;
  return { personEl, settingsEl, cardText, frame };
}
