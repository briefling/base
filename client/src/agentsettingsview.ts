// Settings › Agents (space admins): a compact list of the space's agents (photo, name, role, approval, « in charge » and
// « plugin not up to date » tags) on the left, the selected agent's sheet on the right; on a phone the sheet replaces the
// list, with a back button, like the Radar and Memory views. The sheet gathers what concerns that agent: identity (role,
// photo, identity card), presence in the space, agent in charge, its own max threads, command approvals, the actions it
// may take (read only: they are set in Settings › Actions), new link and removal. Under the list stay what concerns all
// agents: agents calling each other, parallel work (mode, default max threads), the invitation, the machine. Everything but the identity card edits the space form
// (client/src/spaces.ts), saved by the Settings' save bar; the card saves on its own (client/src/agentcardsview.ts).
import type { AgentPlugin, SpaceSettings } from '../../protocol/frames.ts';
import { MAX_PARALLEL, MAX_ROLE } from '../../protocol/frames.ts';
import { APPROVAL_MODES, type ApprovalMode } from '../../protocol/approval.ts';
import { latestFor, pluginStatus } from '../../protocol/plugin.ts';
import { RELAY_MAX_BOUNDS } from '../../protocol/relay.ts';
import type { AgentFeature } from '../../protocol/agentcaps.ts';
import { capRows, capWarn } from './agentcaps.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';
import { agentOwnersOf, approvalOf, resourceOf, setAgent, setAgentMax, setAgentOwner, setAgentRole, setApproval, setDefault, setMax, setMode, type SpaceForm } from './spaces.ts';

/** What the Settings page lends the tab on each render. */
export interface AgentsTabCtx {
  f: SpaceForm;
  /** Replaces the form and renders. */
  set(g: SpaceForm): void;
  /** The form as it is now (an input's handler runs after later renders). */
  form(): SpaceForm;
  cur: SpaceSettings | null;
  creating: boolean;
  /** The space's members as the form has them (id, display name): the choices of an agent's human owner. */
  members: { id: string; name: string }[];
  /** Every agent the list shows: those of the hub plus those of the form. */
  agents: string[];
  plugins: Record<string, AgentPlugin>;
  /** Agents newly set to « Always » (risk box needed). */
  risky: string[];
  /** The photo field of an agent (main.ts' avatar picker, writing the form). */
  avatar(a: string): HTMLElement;
  renewBtn(a: string): HTMLElement | null;
  removeBtn(a: string): HTMLElement | null;
  /** Under the list: invitation, machine (built by the Settings page, which owns their hub answers). */
  below: (HTMLElement | null)[];
  /** Opens Settings › Actions. */
  toActions(): void;
}
export interface AgentsTab {
  el(c: AgentsTabCtx): HTMLElement;
  /** Route hook, out of the tab: the phone shows the list again on the next entry. */
  leave(): void;
}

const APV_KEY: Record<ApprovalMode, Key> = { agent: 'apv_agent', always: 'apv_always', trusted: 'apv_trusted', contributor: 'apv_contributor' };
const APV_SHORT: Record<ApprovalMode, Key> = { agent: 'apv_s_agent', always: 'apv_s_always', trusted: 'apv_s_trusted', contributor: 'apv_s_contributor' };

export function agentsTabModule(k: UiKit, cap: (s: string) => string, card?: (space: string, agent: string) => HTMLElement): AgentsTab {
  const { h, t } = k;
  // The agent shown (per space), and whether the phone shows its sheet instead of the list.
  let sel = '', selSpace = '', opened = false;

  /** Plugin release of the agent's instance vs the published one (an ACP bridge: vs the bridge's own release). */
  const pluginTag = (plugin: AgentPlugin | undefined, quiet = false) => {
    const version = plugin?.version, latest = latestFor(plugin?.kind).version;
    const st = pluginStatus(version, latest);
    if (st === 'unknown') return quiet ? null : h('span', { class: 'sp-tag unknown tip tip-below', 'data-tip': t('plugin_unknown_tip') }, t('plugin_unknown'));
    if (st === 'current') return quiet ? null : h('span', { class: 'sp-tag ok' }, t('plugin_current', { v: version! }));
    // the list row says it short (« plugin 0.3.95 »), the sheet in full
    return h('span', { class: 'sp-tag tip tip-below', 'data-tip': t('plugin_outdated_tip', { v: latest }) }, t(quiet ? 'ag_plugin_old' : 'plugin_outdated', { v: version! }));
  };
  /** « What it can do here » (protocol/agentcaps.ts): one line per feature, from the tools its plugin or bridge
   *  announced; nothing announced = « capabilities unknown ». */
  const capList = (fs: readonly AgentFeature[]) => fs.map(f => t(`cap_${f}` as Key).toLowerCase()).join(', ');
  function capsSec(c: AgentsTabCtx, a: string) {
    const tools = c.plugins[a]?.tools, rows = capRows(tools);
    const lbl = h('div', { class: 'rd-lbl' }, t('cap_title'));
    if (!rows) return h('section', { class: 'ag-sec', 'data-k': 'ag-caps' }, lbl,
      h('span', { class: 'sp-tag unknown tip tip-below', 'data-k': 'ag-caps-unknown', 'data-tip': t('cap_unknown_tip') }, t('cap_unknown')));
    const n = rows.filter(r => r.on).length;
    return h('section', { class: 'ag-sec', 'data-k': 'ag-caps' }, lbl,
      h('div', { class: 'sp-hint ag-cap-n' }, t('cap_count', { n, total: rows.length })),
      h('ul', { class: 'ag-caps' }, ...rows.map(r => h('li', { class: r.on ? 'on' : 'off', 'data-cap': r.feature, 'aria-label': `${t(`cap_${r.feature}` as Key)} : ${t(r.on ? 'cap_ok' : 'cap_no')}` },
        h('span', { class: 'ag-cap-m', 'aria-hidden': 'true' }, r.on ? '✓' : '–'), h('span', { 'aria-hidden': 'true' }, t(`cap_${r.feature}` as Key))))),
      h('details', { class: 'ag-tools' }, h('summary', {}, t('cap_tools')), h('div', { class: 'ag-chips' }, ...(tools ?? []).map(x => h('code', { class: 'ag-chip' }, x)))));
  }
  /** The agent in charge lacks a feature that role needs: one warning line (unknown = none). */
  const chargeWarn = (c: AgentsTabCtx, a: string) => {
    const miss = c.f.defaultAgent === a ? capWarn(c.plugins[a]?.tools, 'default') : null;
    return miss?.length ? h('div', { class: 'sp-hint ag-cap-warn', 'data-k': 'ag-cap-warn' }, t('cap_warn_default', { agent: cap(a), list: capList(miss) })) : null;
  };
  /** Hermes' prompt cache left on its 5-minute default (briefling.app/docs/setup, step 8); nothing otherwise. */
  const cacheTag = (ttl: string | undefined) => ttl !== '5m' ? null
    : h('span', { class: 'sp-tag tip tip-below', 'data-k': 'sp-cache-ttl', 'data-tip': t('cache_ttl_tip') }, t('cache_ttl_5m'));

  function relayField(c: AgentsTabCtx) {
    const el = h('input', { type: 'number', class: 'mem-num', min: RELAY_MAX_BOUNDS[0], max: RELAY_MAX_BOUNDS[1], step: 1, 'data-k': 'sp-relay-max', 'aria-label': t('relay_max'),
      oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value; c.set({ ...c.form(), relayMax: v === '' ? NaN : Number(v) }); } }) as HTMLInputElement;
    el.value = Number.isFinite(c.f.relayMax) ? String(c.f.relayMax) : '';
    return h('div', { class: 'sp-field' }, h('label', { class: 'label' }, t('relay_max')),
      h('div', { class: 'mem-batch' }, h('span', {}, t('relay_max_a')), el, h('span', {}, t('relay_max_b'))),
      h('div', { class: 'sp-hint' }, t('relay_max_hint')));
  }

  /** Parallel work, for every agent: strict (one thread at a time) or cooperative with the default max threads. */
  function parallelField(c: AgentsTabCtx) {
    const { f } = c;
    const mode = (m: SpaceForm['mode'], label: string, desc: string) => h('label', { class: `sp-row sp-mode ${f.mode === m ? '' : 'off'}` },
      h('input', { type: 'radio', name: 'sp-mode', value: m, 'data-k': `sp-mode-${m}`, checked: f.mode === m, onchange: () => c.set(setMode(c.form(), m)) }),
      h('span', { class: 'sp-name' }, h('b', {}, label), h('span', { class: 'sp-desc' }, desc)));
    const max = h('input', { type: 'number', min: 2, max: MAX_PARALLEL, step: 1, value: Number.isFinite(f.max) ? f.max : '', 'data-draft': 'sp-max', 'data-k': 'sp-max',
      class: 'mem-num', 'aria-label': t('par_max'), oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value; c.set(setMax(c.form(), v === '' ? NaN : Number(v))); } });
    return h('div', { class: 'sp-field ag-par', 'data-k': 'sp-parallel' }, h('label', { class: 'label' }, t('parallel')),
      mode('strict', t('par_strict'), t('par_strict_desc')),
      mode('cooperative', t('par_coop'), t('par_coop_desc')),
      f.mode === 'cooperative' ? h('div', { class: 'mem-batch' }, h('span', {}, t('par_max')), max) : null,
      f.mode === 'cooperative' ? h('div', { class: 'sp-hint' }, t('par_max_hint', { max: MAX_PARALLEL })) : null);
  }
  /** The agent's own max threads when it differs from the space's (cooperative mode only), else null. */
  const ownMax = (f: SpaceForm, a: string) => f.mode === 'cooperative' && a in f.byAgent && f.byAgent[a] !== f.max ? f.byAgent[a] : null;

  /**
   * One row of the list: the « In the space » box (beside the button, never inside: no control nested in a button),
   * then photo, name, role · approval (· its own max threads), tags (in charge, plugin not up to date).
   */
  function line(c: AgentsTabCtx, a: string, on: boolean) {
    const { f } = c, here = f.agents.includes(a), role = (f.agentRoles[a] ?? '').trim(), own = here ? ownMax(f, a) : null;
    const sub = [role, here ? t('ag_apv_sub', { mode: t(APV_SHORT[approvalOf(f, a)]) }) : t('ag_absent'), own !== null ? k.tn('ag_max_sub', own) : ''].filter(Boolean).join(' · ');
    return h('div', { class: `ag-lr${on ? ' on' : ''}`, role: 'listitem' },
      h('label', { class: 'ag-in', title: t('in_space') },
        h('input', { type: 'checkbox', 'data-k': `sp-in-${a}`, checked: here, 'aria-label': t('ag_in_of', { name: cap(a) }),
          onchange: (e: Event) => c.set(setAgent(c.form(), a, (e.target as HTMLInputElement).checked)) })),
      h('button', { class: `rd-li ag-li${on ? ' on' : ''}${here ? '' : ' off'}`, type: 'button', 'data-agent': a, 'aria-current': on ? 'true' : undefined,
        onclick: () => { sel = a; opened = true; k.render(); } },
        h('span', { class: 'ag-av' }, avatarOf(c, a)),
        h('span', { class: 'rd-main' }, h('span', { class: 'rd-title' }, cap(a)), sub ? h('span', { class: 'ag-sub' }, sub) : null),
        h('span', { class: 'ag-side' }, f.defaultAgent === a ? h('span', { class: 'sp-tag ag-charge' }, t('in_charge')) : null, pluginTag(c.plugins[a], true))));
  }
  // Photo in the list: the face the app shows elsewhere (the form's new photo first, '' = initials).
  function avatarOf(c: AgentsTabCtx, a: string) {
    const src = a in c.f.agentAvatars ? c.f.agentAvatars[a] : c.cur ? k.personAvatar(a, 'agent', c.cur.id) : '';
    return src ? h('img', { class: 'ag-img', src, alt: '' }) : h('span', { class: 'ag-ini' }, a.slice(0, 2).toUpperCase());
  }

  /** The sheet of the selected agent. */
  function sheet(c: AgentsTabCtx, a: string) {
    const { f } = c, here = f.agents.includes(a);
    const sec = (label: Key, ...kids: (Node | null)[]) => h('section', { class: 'ag-sec' }, h('div', { class: 'rd-lbl' }, t(label)), ...kids);
    const row = (label: string, input: Node | null) => h('div', { class: 'ag-row' }, h('span', { class: 'ag-lbl' }, label), input);
    const role = h('input', { class: 'sp-role', value: f.agentRoles[a] ?? '', maxlength: MAX_ROLE, 'data-draft': `sp-role-${a}`, placeholder: t('role_ph_agent'),
      'aria-label': t('role_of', { name: cap(a) }), disabled: !here, autocomplete: 'off',
      oninput: (e: Event) => c.set(setAgentRole(c.form(), a, (e.target as HTMLInputElement).value)) });
    const apv = h('select', { 'data-k': `sp-apv-${a}`, 'aria-label': t('apv_of', { name: cap(a) }), disabled: !here,
      onchange: (e: Event) => c.set(setApproval(c.form(), a, (e.target as HTMLSelectElement).value as ApprovalMode)) },
      ...APPROVAL_MODES.map(m => h('option', { value: m, selected: approvalOf(f, a) === m }, t(APV_KEY[m]))));
    // Human owner (hub/src/agentowners.ts): one member, '' = none yet; the agents @mention them when this one is down.
    const owner = agentOwnersOf(f)[a] ?? '';
    const ownerSel = h('select', { 'data-k': `sp-owner-${a}`, 'aria-label': t('ag_owner_of', { name: cap(a) }), disabled: !here,
      onchange: (e: Event) => c.set(setAgentOwner(c.form(), a, (e.target as HTMLSelectElement).value)) },
      h('option', { value: '', selected: !owner }, t('ag_owner_none')),
      ...c.members.map(m => h('option', { value: m.id, selected: owner === m.id }, m.name)));
    // Its own max threads: '' = the space's (cooperative), disabled in strict mode (always 1).
    const own = f.byAgent[a];
    const maxSel = h('select', { 'data-k': `sp-agmax-${a}`, 'aria-label': t('ag_max_of', { name: cap(a) }), disabled: !here || f.mode === 'strict',
      onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; c.set(setAgentMax(c.form(), a, v === '' ? null : Number(v))); } },
      f.mode === 'strict' ? h('option', { value: '', selected: true }, t('ag_max_strict'))
        : h('option', { value: '', selected: own === undefined }, t('ag_max_space', { n: Number.isFinite(f.max) ? f.max : '?' })),
      ...(f.mode === 'strict' ? [] : Array.from({ length: MAX_PARALLEL }, (_, i) => i + 1).map(n => h('option', { value: String(n), selected: own === n }, String(n)))));
    // Actions this agent may take: none ticked on an action = every agent of the space.
    const mine = f.resources.filter(r => !r.agents.length || r.agents.includes(a)).map(resourceOf).filter(Boolean);
    const toActions = h('a', { href: '#', class: 'ag-goto', 'data-k': 'ag-to-actions', onclick: (e: Event) => { e.preventDefault(); c.toActions(); } }, t('ag_actions_where'));
    return h('article', { class: 'rd-detail ag-detail', 'data-detail': a },
      h('div', { class: 'rd-dhead' },
        h('button', { class: 'btn ic rd-back', type: 'button', 'data-k': 'ag-back', title: t('ag_back'), 'aria-label': t('ag_back'), onclick: () => { opened = false; k.render(); } }, '‹'),
        c.avatar(a), h('h3', { class: 'ag-name' }, cap(a)), pluginTag(c.plugins[a]), cacheTag(c.plugins[a]?.cacheTtl)),
      sec('ag_identity',
        row(t('ag_role'), role),
        !c.creating && c.cur!.agents.includes(a) && card ? h('div', { class: 'ag-card' }, h('span', { class: 'ag-lbl' }, t('idc_title')), card(c.cur!.id, a)) : null),
      sec('ag_in_space',
        row(t('ag_default'), h('label', { class: 'sp-check' }, h('input', { type: 'radio', name: 'sp-default', 'data-k': `sp-default-${a}`, checked: f.defaultAgent === a, disabled: !here,
          onchange: () => c.set(setDefault(c.form(), a)) }), t(f.defaultAgent === a ? 'ag_default_yes' : 'ag_default_set'))),
        chargeWarn(c, a),
        row(t('ag_owner'), ownerSel),
        h('div', { class: `sp-hint${here && !owner ? ' ag-owner-unset' : ''}`, 'data-k': 'ag-owner-hint' }, t(here && !owner ? 'ag_owner_unset' : 'ag_owner_hint')),
        c.f.driver !== 'board' ? row(t('ag_max'), maxSel) : null,
        c.f.driver !== 'board' ? h('div', { class: 'sp-hint', 'data-k': 'ag-max-hint' }, t(f.mode === 'strict' ? 'ag_max_hint_strict' : 'ag_max_hint')) : null),
      capsSec(c, a),
      sec('apv_title', row(t('ag_apv_who'), apv), h('div', { class: 'sp-hint' }, t('apv_hint')),
        c.risky.includes(a) ? h('label', { class: `sp-row sp-mode mem-ack ${f.approvalAck ? '' : 'off'}` },
          h('input', { type: 'checkbox', 'data-k': 'sp-apv-ack', checked: f.approvalAck, onchange: (e: Event) => c.set({ ...c.form(), approvalAck: (e.target as HTMLInputElement).checked }) }),
          h('span', { class: 'sp-name' }, h('b', {}, t('mem_ack')), h('span', { class: 'sp-desc' }, t('apv_ack_desc', { agents: c.risky.map(cap).join(', ') })))) : null),
      // Hub logs (protocol/logs.ts): one agent of the space at most; ticking it here unticks the previous one.
      sec('ag_logs', h('label', { class: 'sp-check' }, h('input', { type: 'checkbox', 'data-k': `sp-logs-${a}`, checked: f.logsAgent === a && here, disabled: !here,
        'aria-label': t('ag_logs_of', { name: cap(a) }), onchange: (e: Event) => c.set({ ...c.form(), logsAgent: (e.target as HTMLInputElement).checked ? a : '' }) }), t('ag_logs_on')),
        h('div', { class: 'sp-hint' }, t('ag_logs_hint'))),
      c.f.driver !== 'board' ? sec('ag_actions',
        mine.length ? h('div', { class: 'ag-chips', 'data-k': 'ag-actions' }, ...mine.map(n => h('code', { class: 'ag-chip' }, n))) : h('div', { class: 'sp-hint', 'data-k': 'ag-actions' }, t('ag_actions_none')),
        toActions) : null,
      !c.creating ? h('div', { class: 'rd-actions ag-acts' }, c.renewBtn(a), c.removeBtn(a)) : null);
  }

  function el(c: AgentsTabCtx) {
    const space = c.cur?.id ?? 'new';
    if (selSpace !== space) { selSpace = space; sel = ''; opened = false; }
    const list = c.agents;
    const a = list.includes(sel) ? sel : list.includes(c.f.defaultAgent) ? c.f.defaultAgent : list[0];
    const open = opened && a === sel;
    return h('section', { class: `ov-block ag-tab${open ? ' has-open' : ''}`, 'data-k': 'sp-agents-tab' },
      h('div', { class: 'group label ag-head' }, t('agents')),
      list.length ? h('div', { class: 'ag-lay' },
        h('div', { class: 'ag-list rd-items', role: 'list' }, ...list.map(x => line(c, x, x === a))),
        sheet(c, a)) : h('div', { class: 'empty' }, t('no_agents')),
      h('div', { class: 'ag-below' }, h('div', { class: 'sp-hint' }, t('agents_hint')),
        c.f.agents.length > 1 ? relayField(c) : null, c.f.driver !== 'board' ? parallelField(c) : null, ...c.below));
  }
  return { el, leave: () => { opened = false; } };
}
