// « Bienvenue » topic, client side (protocol/welcome.ts, hub/src/welcome.ts): a hint above the composer of the person's
// own welcome topic (« your first name, then Send ») until they wrote there; then the hub's two lines after the first
// name: the checked plan and the agent's identity card (`Message.welcome`).
// A module in its own file (rule mwteqht0db76ec3f1d11): main.ts only places `helloEl` and `welcomeLineEl`.
import type { Message, PublicThread } from '../../protocol/frames.ts';
import { planRows, type AgentFacts, type WelcomeLine, type WelcomeStep } from '../../protocol/welcome.ts';
import { isAgentFeature } from '../../protocol/agentcaps.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';

/** The hint shows in my own welcome topic while I have written nothing there. */
export const showsHello = (f: Pick<PublicThread, 'welcome'>, me: string, msgs: readonly Pick<Message, 'author' | 'deleted'>[]): boolean =>
  !!f.welcome && f.welcome.by === me && !msgs.some(m => m.author.kind === 'human' && m.author.id === me && !m.deleted);

/** « Your first name, then Send »: the one question of the welcome topic. */
export function helloEl(k: UiKit, f: PublicThread, msgs: readonly Message[], ta: () => HTMLTextAreaElement): HTMLElement | null {
  if (!showsHello(f, k.me(), msgs)) return null;
  return k.h('div', { class: 'wl-hello', 'data-k': 'wl-hello' },
    k.h('button', { type: 'button', class: 'linkbtn', onclick: () => ta().focus() }, k.icon('coffee', 14) as unknown as Node, k.t('wl_hello')),
    k.h('span', { class: 'wl-hint' }, k.t('wl_hello_hint')));
}

/** Engine line of the card: « Hermes · version 0.3.109 », « Agent via the ACP bridge · version 0.3.67 », « not connected ». */
export function engineKey(f: Pick<AgentFacts, 'engine'>): Key {
  return f.engine === 'hermes' ? 'wl_eng_hermes' : f.engine === 'acp' ? 'wl_eng_acp' : 'wl_eng_none';
}

/** The declared lines of the agent's own card that the card shows (model, system, machine), else its whole text. */
export function declaredLines(text: string | null | undefined): string[] {
  if (!text) return [];
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const wanted = lines.filter(l => /^(mod[eè]le|model|syst[eè]me|system|os|machine)\s*:/i.test(l));
  return (wanted.length ? wanted : lines).slice(0, 6);
}

export interface WelcomeLineDeps {
  /** The agent's own identity card text in the space (client/src/agentcardsview.ts), null = none yet. */
  card(space: string, agent: string): string | null;
  cap(agent: string): string;
}

const STEP_KEYS: Record<WelcomeStep, Key> = { name: 'wl_st_name', agent: 'wl_st_agent', access: 'wl_st_access', task: 'wl_st_task', week: 'wl_st_week' };

/** The checked plan or the agent's card, posted by the hub in the welcome topic. */
export function welcomeLineEl(k: UiKit, m: Message, th: PublicThread, x: WelcomeLineDeps): HTMLElement | null {
  const l: WelcomeLine | undefined = m.welcome;
  if (!l) return null;
  const { h, t } = k, agent = x.cap(l.agent);
  if (l.kind === 'task') return taskCardEl(k, m, th, l, agent);
  if (l.kind === 'arrival') {
    const who = l.person ? (k.personName(l.person) ?? l.name) : l.name;
    return h('div', { class: 'wl-card wl-arrival', 'data-k': 'wl-arrival' },
      h('div', { class: 'wl-t' }, t('wl_arrival', { name: who || '?', agent })),
      h('div', { class: 'wl-hint' }, t('wl_arrival_hint', { agent })),
      l.topic ? h('a', { class: 'linkbtn', href: `#/${encodeURIComponent(th.space)}/${encodeURIComponent(l.topic)}` }, t('wl_arrival_open')) : null);
  }
  if (l.kind === 'plan') {
    const rows = planRows(l.done ?? [], l.skipped ?? []);
    return h('div', { class: 'wl-card wl-plan', 'data-k': 'wl-plan' },
      h('div', { class: 'wl-t' }, l.name ? t('wl_plan_title', { name: l.name }) : t('wl_plan_title_anon')),
      h('ol', { class: 'wl-steps' }, ...rows.map(r => h('li', { class: `wl-step ${r.state}`, 'data-k': `wl-st-${r.step}` },
        h('span', { class: 'wl-mark' }, r.state === 'done' ? k.icon('check', 14) as unknown as Node : r.state === 'now' ? '●' : r.state === 'skipped' ? '–' : '○'),
        h('span', { class: 'wl-lbl' }, t(STEP_KEYS[r.step], { agent })),
        r.state === 'now' ? h('span', { class: 'wl-now' }, t('wl_in_progress')) : r.state === 'skipped' ? h('span', { class: 'wl-now wl-skip' }, t('wl_skipped')) : null))));
  }
  const f = l.facts ?? { engine: null, caps: null };
  const declared = declaredLines(x.card(th.space, l.agent));
  const caps = (f.caps ?? []).filter(isAgentFeature);
  const owner = f.owner ? (k.personName(f.owner) ?? f.owner.slice(0, 6)) : null;
  const row = (label: string, ...val: (Node | string | null)[]) => h('div', { class: 'wl-row' }, h('span', { class: 'wl-k' }, label), h('span', { class: 'wl-v' }, ...val));
  return h('div', { class: 'wl-card wl-agent', 'data-k': 'wl-agent' },
    h('div', { class: 'wl-t' }, t('wl_card_title', { agent })),
    h('div', { class: 'wl-sec' }, h('div', { class: 'wl-h' }, t('wl_declared')),
      declared.length ? h('div', { class: 'wl-decl', 'data-k': 'wl-decl' }, ...declared.map(d => h('div', {}, d)))
        : h('div', { class: 'wl-wait' }, t('wl_declared_wait', { agent }))),
    h('div', { class: 'wl-sec' }, h('div', { class: 'wl-h' }, t('wl_hub_knows')),
      row(t('wl_engine'), t(engineKey(f)), f.version ? ` · ${t('wl_version', { v: f.version })}` : ''),
      row(t('wl_can'), f.caps === null ? t('cap_unknown') : caps.length ? caps.map(c => t(`cap_${c}` as Key)).join(' · ') : t('wl_can_none')),
      row(t('wl_never'), t('wl_never_list')),
      owner ? row(t('wl_owner'), owner) : null),
    l.others?.length ? h('div', { class: 'wl-sec' }, h('div', { class: 'wl-h' }, t('wl_others')),
      ...l.others.map(o => h('div', { class: 'wl-other', 'data-k': `wl-other-${o.id}` },
        h('b', {}, x.cap(o.id)), o.role ? ` · ${o.role}` : '', ` — ${t(engineKey(o))}`))) : null);
}

/** The pick sent for « What shall we start with? »: an example's index, or the typed « something else ». */
export function taskPick(i: number | null, text: string): { pick: number } | { text: string } | null {
  if (i !== null) return i >= 0 && i < 3 ? { pick: i } : null;
  const s = text.trim();
  return s ? { text: s.slice(0, 4000) } : null;
}

// The conversation is morphed, not rebuilt: a live node keeps the handlers of its first build, so the card's state
// (« something else » open, its draft, a send under way, the error) lives here per card and every change goes
// through `k.render()`.
const elseOpen = new Set<string>(), elseDraft = new Map<string, string>(), busy = new Set<string>(), errs = new Map<string, string>();

/** « What shall we start with? » (plan step 4): three examples and « something else »; a pick opens a normal thread. */
function taskCardEl(k: UiKit, m: Message, th: PublicThread, l: WelcomeLine, agent: string): HTMLElement {
  const { h, t } = k;
  const mine = th.welcome?.by === k.me();
  if (l.opened) return h('div', { class: 'wl-card wl-task', 'data-k': 'wl-task' },
    h('div', { class: 'wl-t' }, t('wl_task_title')),
    h('div', { class: 'wl-hint' }, t('wl_task_opened', { agent })),
    h('a', { class: 'linkbtn wl-open', href: `#/${encodeURIComponent(th.space)}/${encodeURIComponent(l.opened.thread)}` }, l.opened.title));
  const send = async (p: { pick: number } | { text: string } | null) => {
    if (!p || busy.has(m.id)) return;
    busy.add(m.id); errs.delete(m.id); k.render();
    const r = await k.request({ type: 'welcome.task', thread: th.id, msg: m.id, ...p }, 15000, true) as any;
    busy.delete(m.id);
    if (r?.type === 'ack' && r.thread) { elseDraft.delete(m.id); elseOpen.delete(m.id); location.hash = `#/${encodeURIComponent(th.space)}/${encodeURIComponent(r.thread)}`; return; }
    errs.set(m.id, r?.type === 'error' ? k.errText(r.code) : t('wl_task_err')); k.render();
  };
  const open = elseOpen.has(m.id), off = busy.has(m.id);
  const other = open ? h('textarea', { class: 'wl-other-in', rows: 2, placeholder: t('wl_task_else_ph'), 'data-k': 'wl-task-other',
    oninput: (e: Event) => elseDraft.set(m.id, (e.target as HTMLTextAreaElement).value) }) as HTMLTextAreaElement : null;
  if (other) other.value = elseDraft.get(m.id) ?? '';
  return h('div', { class: 'wl-card wl-task', 'data-k': 'wl-task' },
    h('div', { class: 'wl-t' }, t('wl_task_title')),
    h('div', { class: 'wl-hint' }, mine ? t('wl_task_hint', { agent }) : t('wl_task_theirs')),
    mine ? h('div', { class: 'wl-ex' },
      ...(l.examples ?? []).map((e, i) => h('button', { type: 'button', class: 'wl-ex-btn', 'data-k': `wl-ex-${i}`, ...(off ? { disabled: true } : {}), onclick: () => send(taskPick(i, '')) }, e)),
      open ? null : h('button', { type: 'button', class: 'wl-ex-btn wl-ex-other', 'data-k': 'wl-ex-other', onclick: () => { elseOpen.add(m.id); k.render();
        setTimeout(() => (document.querySelector('[data-k=wl-task-other]') as HTMLTextAreaElement | null)?.focus(), 0); } }, t('wl_task_else'))) : null,
    mine && open ? h('div', { class: 'wl-other-box', 'data-k': 'wl-other-box' }, other,
      h('button', { type: 'button', class: 'btn primary', 'data-k': 'wl-task-go', ...(off ? { disabled: true } : {}), onclick: () => send(taskPick(null, elseDraft.get(m.id) ?? '')) }, ...k.go(t('wl_task_go')))) : null,
    errs.get(m.id) ? h('div', { class: 'wl-err' }, errs.get(m.id)!) : null);
}
