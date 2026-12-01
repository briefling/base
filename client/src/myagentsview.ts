// « My agents » (hub/src/myagents.ts): the agents my account owns (the ones I invited), a card each: the spaces it works
// in as chips (× removes it there; its last space asks first), my pending requests (greyed, × cancels), and « Lend » into another space I am a member of
// (added at once when I administer it, else a request its admins answer). A tab of My account (client/src/accountview.ts). The same module
// shows a space's admins the requests waiting for them, in Settings › Agents (Accept / Refuse).
import type { AgentAsk, HubFrame } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';

type Mine = Extract<HubFrame, { type: 'myagents' }>;
type Asks = Extract<HubFrame, { type: 'myagents.asks' }>;
type Err = Extract<HubFrame, { type: 'error' }>;
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

/** `goSpace`: a chip of a space I am a member of opens it (main.ts closes My account first). */
export function myAgentsModule(k: UiKit, goSpace?: (space: string) => void) {
  const { h, t, render, request } = k;
  let data: Mine | null = null, busy: string | null = null, msg: { err: boolean; text: string } | null = null;
  const pick: Record<string, string> = {}; // agent -> space chosen in its « Lend » select
  let lending: string | null = null; // the agent whose « Lend to a space » is open
  let confirm: { agent: string; space: string } | null = null; // « remove its last space? » shown in that agent's card
  const asks = new Map<string, AgentAsk[] | 'loading'>(), asking = new Set<string>();

  async function load() {
    const r = await request({ type: 'myagents.list' }, 8000) as Mine | null;
    if (r?.type === 'myagents') { data = r; render() }
  }
  async function act(key: string, f: { type: string; agent: string; space: string }, name: string) {
    busy = key; msg = null; render();
    const r = await request(f, 15000, true) as Mine | Err | null;
    busy = null;
    if (r?.type === 'myagents') {
      data = r;
      msg = { err: false, text: t(r.result === 'asked' ? 'ma_asked' : r.result === 'removed' ? 'ma_removed' : r.result === 'cancelled' ? 'ma_cancelled' : 'ma_added', { agent: cap(f.agent), space: name }) };
      k.post({ type: 'admin.spaces' }); // Settings open elsewhere: fresh agents of the space
    } else msg = { err: true, text: k.errText(r?.type === 'error' ? r.code : 'timeout') };
    render();
  }
  /** The tab shows: a fresh list. */
  const show = () => { msg = null; data = null; lending = null; confirm = null; void load() };

  /** The tab's body (My account › My agents): one card per agent, « In: » its spaces as chips (× removes, the last one
   *  after a confirmation in the card), its pending requests as greyed chips (× cancels), « + Lend to a space » opening
   *  the space list only on a click (an always open select read as the agent's current space). */
  function panel(): HTMLElement[] {
    const btn = (key: string, label: string, onclick: () => void, cls = 'btn') => h('button', { class: cls, type: 'button', 'data-k': key, disabled: busy !== null, onclick }, busy === key ? '…' : label);
    const x = (key: string, label: string, onclick: () => void) => h('button', { class: 'ma-x', type: 'button', 'data-k': key, 'aria-label': label, title: label, disabled: busy !== null, onclick }, busy === key ? '…' : '×');
    const mine = new Set((data?.spaces ?? []).map(s => s.id));
    const agents = data?.agents ?? [];
    const body = !data ? [h('div', { class: 'sp-hint' }, t('loading'))]
      : !agents.length ? [h('div', { class: 'sp-hint', 'data-k': 'ma-none' }, t('ma_none'))]
      : agents.map(a => {
        const name = cap(a.agent);
        const taken = new Set([...a.spaces.map(s => s.id), ...a.asked.map(q => q.space)]);
        const free = data!.spaces.filter(s => !taken.has(s.id));
        const chosen = free.find(s => s.id === pick[a.agent]) ?? free[0];
        const rm = (s: { id: string; name: string }) => void act(`ma-rm-${a.agent}-${s.id}`, { type: 'myagents.withdraw', agent: a.agent, space: s.id }, s.name);
        const ask = confirm?.agent === a.agent ? a.spaces.find(s => s.id === confirm!.space) : undefined;
        const chips = [
          ...a.spaces.map(s => h('li', { class: 'ma-sp', 'data-k': `ma-sp-${a.agent}-${s.id}` },
            mine.has(s.id) && goSpace ? h('button', { class: 'ma-go', type: 'button', 'data-k': `ma-open-${a.agent}-${s.id}`, title: t('ma_open', { space: s.name }), onclick: () => goSpace!(s.id) }, s.name)
              : h('span', { class: 'ma-go' }, s.name),
            x(`ma-rm-${a.agent}-${s.id}`, t('ma_remove_from', { agent: name, space: s.name }),
              () => { if (a.spaces.length === 1) { confirm = { agent: a.agent, space: s.id }; msg = null; render() } else rm(s) }))),
          ...a.asked.map(q => h('li', { class: 'ma-sp ma-pending', 'data-k': `ma-ask-${a.agent}-${q.space}`, title: t('ma_waiting') },
            h('span', { class: 'ma-go' }, q.name, h('span', { class: 'ma-wait' }, ` · ${t('ma_pending')}`)),
            x(`ma-cancel-${a.agent}-${q.space}`, t('ma_cancel_ask', { space: q.name }), () => void act(`ma-cancel-${a.agent}-${q.space}`, { type: 'myagents.withdraw', agent: a.agent, space: q.space }, q.name))))];
        return h('div', { class: 'ma-agent', 'data-k': `ma-agent-${a.agent}` },
          h('div', { class: 'ma-head' }, h('span', { class: `dot ${a.connected ? 'ok' : ''}` }), h('b', {}, name),
            h('span', { class: 'sp-me' }, ` · ${a.connected ? t('ma_connected') : t('ma_offline')}`)),
          chips.length ? h('div', { class: 'ma-in', 'data-k': `ma-in-${a.agent}` }, h('span', { class: 'ma-lbl' }, t('ma_in')), h('ul', { class: 'ma-sps' }, ...chips))
            : h('div', { class: 'ma-in ma-nowhere', 'data-k': `ma-nowhere-${a.agent}` }, t('ma_nowhere')),
          ask ? h('div', { class: 'ma-confirm', role: 'alertdialog', 'data-k': `ma-confirm-${a.agent}` },
            h('span', {}, t('ma_last')),
            h('div', { class: 'ma-btns' },
              btn(`ma-keep-${a.agent}`, t('ma_cancel'), () => { confirm = null; render() }, 'btn ghost'),
              btn(`ma-rm-ok-${a.agent}-${ask.id}`, t('ma_remove'), () => { confirm = null; rm(ask) }, 'btn danger'))) : null,
          !chosen ? null
            : lending !== a.agent ? h('button', { class: 'linkbtn ma-lend-open', type: 'button', 'data-k': `ma-lend-open-${a.agent}`, onclick: () => { lending = a.agent; msg = null; render() } }, t('ma_lend_link'))
            : h('div', { class: 'ma-lend', 'data-k': `ma-lend-${a.agent}` },
              h('select', { 'aria-label': t('ma_lend_to', { agent: name }), 'data-k': `ma-pick-${a.agent}`, onchange: (e: Event) => { pick[a.agent] = (e.target as HTMLSelectElement).value; render() } },
                ...free.map(s => h('option', { value: s.id, selected: s.id === chosen.id }, s.name))),
              btn(`ma-go-${a.agent}`, chosen.admin ? t('ma_add') : t('ma_ask'), () => { lending = null; void act(`ma-go-${a.agent}`, { type: 'myagents.lend', agent: a.agent, space: chosen.id }, chosen.name) }, 'btn pri'),
              btn(`ma-lend-close-${a.agent}`, t('ma_cancel'), () => { lending = null; render() }, 'btn ghost')));
      });
    return [h('div', { class: 'sp-hint' }, t('ma_hint')), ...body,
      msg ? h('div', { class: msg.err ? 'sp-err' : 'sp-hint', role: 'status', 'data-k': 'ma-msg' }, msg.text) : null].filter((x): x is HTMLElement => !!x);
  }

  // ---------------------------------------------------------------- Settings › Agents: the space's requests
  async function loadAsks(space: string) {
    asks.set(space, 'loading');
    const r = await request({ type: 'myagents.asks', space }, 8000) as Asks | null;
    if (r?.type === 'myagents.asks') { asks.set(space, r.asks); render() } else asks.delete(space);
  }
  async function answer(space: string, a: AgentAsk, ok: boolean) {
    asking.add(`${space}|${a.agent}`); render();
    const r = await request({ type: 'myagents.answer', space, agent: a.agent, ok }, 15000, true) as Asks | Err | null;
    asking.delete(`${space}|${a.agent}`);
    if (r?.type === 'myagents.asks') { asks.set(space, r.asks); if (ok) k.post({ type: 'admin.spaces' }) } // the agent now in the form
    else { asks.delete(space); msg = { err: true, text: k.errText(r?.type === 'error' ? r.code : 'timeout') } }
    render();
  }
  /** The requests waiting for this space's admins; null when there is none. */
  function asksEl(space: string): HTMLElement | null {
    const list = asks.get(space);
    if (list === undefined) { void loadAsks(space); return null }
    if (list === 'loading' || !list.length) return null;
    return h('section', { class: 'ov-block', 'data-k': 'ma-asks' },
      h('div', { class: 'group label' }, t('ma_asks', { n: list.length })),
      ...list.map(a => {
        const key = `${space}|${a.agent}`, off = asking.has(key);
        return h('div', { class: 'sp-row', 'data-k': `ma-req-${a.agent}` },
          h('span', { class: 'sp-name' }, cap(a.agent), h('span', { class: 'sp-me' }, ` · ${t('ma_asked_by', { name: k.personName(a.by) ?? a.by })}`)),
          h('button', { class: 'btn ghost', type: 'button', 'data-k': `ma-refuse-${a.agent}`, disabled: off, onclick: () => void answer(space, a, false) }, t('ma_refuse')),
          h('button', { class: 'btn pri', type: 'button', 'data-k': `ma-accept-${a.agent}`, disabled: off, onclick: () => void answer(space, a, true) }, t('ma_accept')));
      }));
  }

  return { show, panel, asksEl, reset: () => { asks.clear() } };
}
