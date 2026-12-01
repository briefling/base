// Platform page (#/platform, sidebar entry « Platform », global admins only; hub/src/platform.ts): three panes, the
// pilot requests (client/src/pilotsview.ts), the accounts (validated, quota of spaces) and every space of the platform
// (owner picked among its members, sizes, validated GitHub orgs, archive), member or not. No content: no description,
// no conversation, agents only on the sheets below; the hub sends none and refuses anyone but a global admin. Loaded when a pane opens;
// each change answers with the whole list again. The New space page only creates a space, the same for everyone.
// A row opens its sheet, read only (`#/platform/accounts/<id>`, `#/platform/spaces/<id>`): an
// account's agents (release, status, the spaces each one works in, as links), a space's agents with their function and
// identity card (the one text of a space shown here), their owner as a link. Loaded each time a sheet opens.
import type { HubFrame, PlatformAccount, PlatformAgent, PlatformSpace, PlatformSpaceAgent } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';
import { slug } from './spaces.ts';
import { matches, searchBar, table } from './pftable.ts';
import { presLine } from '../../protocol/presence.ts';

export const PF_TABS = ['requests', 'accounts', 'spaces'] as const;
export type PfTab = typeof PF_TABS[number];
export const isPfTab = (x: unknown): x is PfTab => (PF_TABS as readonly unknown[]).includes(x);

type Platform = Extract<HubFrame, { type: 'platform' }>;
type Err = Extract<HubFrame, { type: 'error' }>;

/** « acme, beta » -> ['acme', 'beta'] (the hub checks each one). */
export const orgsIn = (s: string): string[] => s.split(/[\s,]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
/** '' = unlimited (no quota), else a whole number >= 0; null = not a number. */
export function quotaOf(s: string): { spaces?: number } | null {
  const v = s.trim();
  if (!v) return {};
  return /^\d{1,4}$/.test(v) ? { spaces: Number(v) } : null;
}

export function platformModule(k: UiKit, d: { pilots: { el(q: string, bar: (shown: number, total: number) => HTMLElement): HTMLElement | null; reset(): void }; go(tab: PfTab, item?: string): void }) {
  const { h, t, render, request } = k;
  let data: { accounts: PlatformAccount[]; spaces: PlatformSpace[] } | null = null, loading = false, busy: string | null = null;
  let msg: { err: boolean; text: string } | null = null;
  const drafts = new Map<string, string>(); // quota-<user> / orgs-<space>: what is typed, not saved yet
  // Search per tab and the archived spaces shown or not (hidden by default): kept while the page is on screen.
  const q: Record<PfTab, string> = { requests: '', accounts: '', spaces: '' };
  let archivedOn = false;
  // The open sheet (`accounts/<id>` or `spaces/<id>`) and its agents, null while loading, 'err' when the hub refused.
  let sheet: { key: string; agents: PlatformAgent[] | PlatformSpaceAgent[] | null | 'err' } | null = null;

  async function load() {
    if (loading) return;
    loading = true;
    await reload();
    loading = false;
  }
  async function act(key: string, f: { type: string; [k: string]: unknown }, done: string) {
    busy = key; msg = null; render();
    const r = await request(f, 10000, true) as Platform | Err | null;
    busy = null;
    if (r?.type === 'platform') { data = { accounts: r.accounts, spaces: r.spaces }; drafts.delete(key); msg = { err: false, text: done } }
    else {
      msg = { err: true, text: k.errText(r?.type === 'error' ? r.code : 'timeout') };
      if (r?.type === 'error' && r.code === 'stale' && data) { void reload() } // changed elsewhere: the fresh list, the message kept
    }
    render();
  }
  async function reload() {
    const r = await request({ type: 'platform.list' }, 8000) as Platform | null;
    if (r?.type === 'platform') { data = { accounts: r.accounts, spaces: r.spaces }; render() }
  }
  /** Enter commits the field through its `change` (fired once, on blur), never a second time. */
  const enterBlurs = (e: KeyboardEvent) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() };
  const name = (id: string) => data?.accounts.find(a => a.id === id)?.name ?? id.slice(0, 6);
  /** A row opens its sheet, except a click on one of its controls (quota, owner, orgs, buttons). */
  const opens = (tab: PfTab, id: string) => (e: Event) => { if (!(e.target as HTMLElement).closest('input, select, button, label, a')) { msg = null; d.go(tab, id) } };
  const link = (key: string, text: string, go: () => void) => h('button', { class: 'pf-link', type: 'button', 'data-k': key, onclick: (e: Event) => { e.stopPropagation(); msg = null; go() } }, text);
  const kindOf = (a: { kind?: string }) => a.kind === 'acp' ? 'ACP' : a.kind === 'hermes' ? 'Hermes' : '—';
  /** Online: no age (`since` is the last subscribe, reset by any reconnect: a duration would read as the start of a
   *  session), its time in the tooltip. Offline: « seen 7 h ago » like the presence list, « never seen » without a date. */
  const status = (a: { since?: number; seen?: number }) => {
    if (a.since) return h('span', { class: 'pf-on', title: t('pf_last_connect', { d: new Date(a.since).toLocaleString() }) }, t('pf_online'));
    const l = presLine({ kind: 'human', dot: 'none' }, a.seen, Date.now());
    return h('span', { class: 'pf-off' }, t(`pres_${l.k}` as Parameters<typeof t>[0], 'd' in l ? { d: t(`ago_${l.d.unit}` as Parameters<typeof t>[0], { n: l.d.n }) } : {}));
  };

  async function loadSheet(key: string, f: { type: string; [k: string]: unknown }) {
    sheet = { key, agents: null };
    const r = await request(f, 8000) as Extract<HubFrame, { type: 'platform.agents' | 'platform.space' }> | null;
    if (sheet?.key !== key) return; // another sheet opened meanwhile
    sheet = { key, agents: r && (r.type === 'platform.agents' || r.type === 'platform.space') ? r.agents : 'err' };
    render();
  }

  /** An account's or a space's sheet: a way back, its name, the table of its agents. */
  function sheetPage(tab: 'accounts' | 'spaces', id: string): HTMLElement {
    const key = `${tab}/${id}`;
    if (sheet?.key !== key) void loadSheet(key, tab === 'accounts' ? { type: 'platform.agents', user: id } : { type: 'platform.space', space: id });
    const agents = sheet?.key === key ? sheet.agents : null;
    const acc = tab === 'accounts' ? data?.accounts.find(a => a.id === id) : undefined, sp = tab === 'spaces' ? data?.spaces.find(s => s.id === id) : undefined;
    const title = acc?.name ?? sp?.name ?? id;
    const back = h('button', { class: 'btn ghost pf-back', type: 'button', 'data-k': 'pf-back', onclick: () => { msg = null; d.go(tab) } }, `← ${t(`pf_tab_${tab}`)}`);
    const sub = acc ? [acc.email ?? '', t(acc.validated ? 'pf_validated' : 'pf_not_validated')].filter(Boolean).join(' · ') : sp ? [sp.id, sp.owner ? t('pf_owner_is', { name: name(sp.owner) }) : ''].filter(Boolean).join(' · ') : '';
    let body: HTMLElement;
    if (agents === null) body = h('div', { class: 'blank' }, t('ex_loading'));
    else if (agents === 'err') body = h('div', { class: 'sp-err', role: 'status', 'data-k': 'pf-sheet-err' }, k.errText('timeout'));
    else if (tab === 'accounts') body = table(k, { key: 'acc-agents', cols: [t('pf_col_agent'), t('pf_col_type'), t('pf_col_version'), t('pf_col_status'), t('pf_col_spaces')], empty: t('pf_no_agent'),
      rows: (agents as PlatformAgent[]).map(a => h('tr', { 'data-k': `pf-ag-${a.agent}` },
        h('td', { class: 'pf-strong' }, a.agent), h('td', {}, kindOf(a)), h('td', { class: 'pf-id' }, a.version ?? '—'), h('td', { 'data-k': `pf-ag-st-${a.agent}` }, status(a)),
        h('td', { class: 'pf-links' }, ...a.spaces.map(s => link(`pf-ag-sp-${a.agent}-${s.id}`, s.name + (s.archived ? ` (${t('pf_archived').toLowerCase()})` : ''), () => d.go('spaces', s.id)))))) });
    else body = table(k, { key: 'sp-agents', cols: [t('pf_col_agent'), t('role'), t('pf_col_card'), t('pf_col_owner'), t('pf_col_status')], empty: t('pf_no_agent'),
      rows: (agents as PlatformSpaceAgent[]).map(a => h('tr', { 'data-k': `pf-sa-${a.agent}` },
        h('td', { class: 'pf-strong' }, a.agent), h('td', {}, a.role ?? '—'), h('td', { class: 'pf-card', 'data-k': `pf-sa-card-${a.agent}` }, a.card ?? '—'),
        h('td', { class: 'pf-links' }, a.owner ? link(`pf-sa-own-${a.agent}`, name(a.owner), () => d.go('accounts', a.owner)) : h('span', { class: 'sp-tag expired', 'data-k': `pf-sa-noown-${a.agent}` }, t('pf_no_owner'))),
        h('td', {}, status(a)))) });
    return h('section', { class: 'ov-block', 'data-k': `pf-sheet-${tab}` },
      back,
      h('div', { class: 'group label', 'data-k': 'pf-sheet-title' }, title),
      sub ? h('div', { class: 'sp-hint' }, sub) : null,
      h('div', { class: 'sp-hint' }, t(tab === 'accounts' ? 'pf_acc_sheet_hint' : 'pf_sp_sheet_hint')),
      body);
  }

  function account(a: PlatformAccount) {
    const key = `quota-${a.id}`, cur = a.quota?.spaces === undefined ? '' : String(a.quota.spaces);
    const save = () => {
      if ((drafts.get(key) ?? cur).trim() === cur) return;
      const q = quotaOf(drafts.get(key) ?? cur);
      if (!q) { msg = { err: true, text: t('pf_quota_bad') }; render(); return }
      void act(key, { type: 'platform.account', user: a.id, validated: a.validated, quota: q }, t('pf_saved'));
    };
    return h('tr', { class: 'pf-open', 'data-k': `pf-acc-${a.id}`, onclick: opens('accounts', a.id) },
      h('td', { class: 'pf-strong' }, link(`pf-open-acc-${a.id}`, a.name, () => d.go('accounts', a.id))),
      h('td', { 'data-k': `pf-mail-${a.id}` }, a.email ?? ''),
      h('td', {}, t(a.validated ? 'pf_validated' : 'pf_not_validated'),
        a.invite ? h('span', { class: `sp-tag ${a.invite === 'expired' ? 'expired' : ''}`, 'data-k': `pf-inv-${a.id}` }, t(a.invite === 'expired' ? 'invite_expired' : 'invite_pending')) : null),
      h('td', { class: 'pf-num' }, String(a.spaces)), h('td', { class: 'pf-num' }, String(a.owned)),
      h('td', {}, h('input', { class: 'pf-quota', 'data-k': `pf-quota-${a.id}`, inputmode: 'numeric', size: 4, value: drafts.get(key) ?? cur, placeholder: '∞', 'aria-label': t('pf_quota_of', { name: a.name }),
        title: t('pf_quota_hint'), disabled: busy !== null || !a.validated, oninput: (e: Event) => { drafts.set(key, (e.target as HTMLInputElement).value) },
        onkeydown: enterBlurs, onchange: save })),
      h('td', { class: 'pf-act' }, h('button', { class: `btn ${a.validated ? 'ghost' : ''}`, 'data-k': `pf-val-${a.id}`, disabled: busy !== null,
        onclick: () => void act(`val-${a.id}`, { type: 'platform.account', user: a.id, validated: !a.validated, ...(a.quota ? { quota: a.quota } : {}) }, t('pf_saved')) },
        t(a.validated ? 'pf_unvalidate' : 'pf_validate'))));
  }

  function space(s: PlatformSpace) {
    const key = `orgs-${s.id}`, cur = s.repoOrgs.join(', ');
    const save = () => { if ((drafts.get(key) ?? cur) !== cur) void act(key, { type: 'platform.repoOrgs', space: s.id, version: s.version, repoOrgs: orgsIn(drafts.get(key) ?? cur) }, t('pf_saved')) };
    return h('tr', { class: `pf-open ${s.archived ? 'off' : ''}`, 'data-k': `pf-sp-${s.id}`, onclick: opens('spaces', s.id) },
      h('td', { class: 'pf-strong' }, link(`pf-open-sp-${s.id}`, s.name, () => d.go('spaces', s.id)),
        s.member ? h('span', { class: 'sp-tag', 'data-k': `pf-mem-${s.id}` }, t('pf_member')) : null,
        s.archived ? h('span', { class: 'sp-tag expired', 'data-k': `pf-arc-${s.id}` }, t('pf_archived')) : null),
      h('td', { class: 'pf-id' }, s.id),
      // Owner: one of its members (the hub refuses anyone else); the old owner stays a member.
      h('td', {}, h('select', { class: 'pf-owner', 'data-k': `pf-owner-${s.id}`, 'aria-label': t('pf_owner_of', { name: s.name }), title: t('pf_owner_hint'), disabled: busy !== null || !s.people.length,
        onchange: (e: Event) => { const o = (e.target as HTMLSelectElement).value; if (o && o !== s.owner) void act(`owner-${s.id}`, { type: 'platform.owner', space: s.id, version: s.version, owner: o }, t('pf_owner_saved', { space: s.name, name: name(o) })) } },
        s.owner ? null : h('option', { value: '', selected: true }, '—'),
        ...[...s.people].sort((a, b) => name(a).localeCompare(name(b))).map(p => h('option', { value: p, selected: p === s.owner }, name(p))))),
      h('td', { class: 'pf-num' }, String(s.members)), h('td', { class: 'pf-num' }, String(s.agents)),
      h('td', {}, h('input', { class: 'pf-orgs', 'data-k': `pf-orgs-${s.id}`, size: 14, spellcheck: 'false', value: drafts.get(key) ?? cur, placeholder: 'acme, …', 'aria-label': t('pf_orgs_of', { name: s.name }),
        disabled: busy !== null, oninput: (e: Event) => { drafts.set(key, (e.target as HTMLInputElement).value) },
        onkeydown: enterBlurs, onchange: save })),
      h('td', { class: 'pf-act' }, h('button', { class: 'btn ghost', 'data-k': `pf-arch-${s.id}`, disabled: busy !== null,
        onclick: () => void act(`arch-${s.id}`, { type: 'platform.archive', space: s.id, version: s.version, on: !s.archived }, t('pf_saved')) },
        t(s.archived ? 'unarchive' : 'archive_space'))));
  }

  /** Create a space for a validated account (hub `platform.create`): its owner alone, the admin not a member. */
  const made = { owner: '', name: '', id: '', idTouched: false };
  function create(accounts: PlatformAccount[]) {
    const ok = accounts.filter(a => a.validated);
    const id = made.idTouched ? made.id : slug(made.name);
    const go = () => {
      const who = ok.find(a => a.id === made.owner);
      if (!who || !made.name.trim() || !id) return;
      void act('create', { type: 'platform.create', space: id, name: made.name.trim(), owner: who.id }, t('pf_created', { space: made.name.trim(), name: who.name })).then(() => {
        if (!msg?.err) { made.owner = ''; made.name = ''; made.id = ''; made.idTouched = false; render() }
      });
    };
    return h('section', { class: 'ov-block', 'data-k': 'pf-create' },
      h('div', { class: 'group label' }, t('pf_create')),
      h('div', { class: 'sp-hint' }, t('pf_create_hint')),
      h('div', { class: 'sp-row pf-row' },
        h('select', { class: 'pf-owner', 'data-k': 'pf-create-owner', 'aria-label': t('pf_create_owner'), disabled: busy !== null,
          onchange: (e: Event) => { made.owner = (e.target as HTMLSelectElement).value; render() } },
          h('option', { value: '', selected: !made.owner }, `${t('pf_create_owner')}…`),
          ...ok.map(a => h('option', { value: a.id, selected: a.id === made.owner }, a.name))),
        h('input', { class: 'pf-name', 'data-k': 'pf-create-name', size: 16, value: made.name, placeholder: t('pf_create_name'), 'aria-label': t('pf_create_name'), disabled: busy !== null,
          oninput: (e: Event) => { made.name = (e.target as HTMLInputElement).value; render() } }),
        h('input', { class: 'pf-orgs', 'data-k': 'pf-create-id', size: 12, spellcheck: 'false', maxlength: 32, value: id, placeholder: t('pf_create_id'), 'aria-label': t('pf_create_id'), disabled: busy !== null,
          oninput: (e: Event) => { made.id = (e.target as HTMLInputElement).value.trim().toLowerCase(); made.idTouched = true; render() } }),
        h('button', { class: 'btn', 'data-k': 'pf-create-btn', disabled: busy !== null || !made.owner || !made.name.trim() || !id, onclick: go }, t('pf_create_btn'))));
  }

  /** The page: header, the three panes as tabs, the open one; the lists load when their pane opens. */
  function page(tab: PfTab, item?: string): HTMLElement {
    const bar = (shown: number, total: number, extra?: HTMLElement) => searchBar(k, { key: tab, value: q[tab], set: v => { q[tab] = v; render() }, shown, total, extra });
    let body: HTMLElement | null = null;
    if (tab !== 'requests' && data === null) void load();
    if (!item || tab === 'requests') sheet = null; // back on a list: the sheet reloads when it opens again
    if (tab === 'requests') body = d.pilots.el(q.requests, bar);
    else if (item) body = sheetPage(tab, item);
    else if (data === null) body = null;
    else if (tab === 'accounts') {
      const rows = data.accounts.filter(a => matches(q.accounts, [a.name, a.id, a.email ?? '']));
      body = h('section', { class: 'ov-block', 'data-k': 'pf-accounts' },
        h('div', { class: 'group label' }, t('pf_accounts', { n: data.accounts.length })),
        h('div', { class: 'sp-hint' }, t('pf_hint')),
        bar(rows.length, data.accounts.length),
        table(k, { key: 'accounts', cols: [t('pf_col_name'), t('pf_col_email'), t('pf_col_status'), t('pf_col_member_of'), t('pf_col_owns'), t('pf_col_quota'), ''], rows: rows.map(account), empty: t('pf_none') }));
    } else {
      const archived = data.spaces.filter(s => s.archived).length;
      const rows = data.spaces.filter(s => (archivedOn || !s.archived) && matches(q.spaces, [s.name, s.id, s.owner ? name(s.owner) : '']));
      const toggle = h('label', { class: 'pf-toggle', 'data-k': 'pf-show-archived' },
        h('input', { type: 'checkbox', 'data-k': 'pf-archived-on', checked: archivedOn, onchange: (e: Event) => { archivedOn = (e.target as HTMLInputElement).checked; render() } }),
        t('pf_show_archived', { n: archived }));
      body = h('section', { class: 'ov-block', 'data-k': 'pf-spaces' },
        h('div', { class: 'group label' }, t('pf_spaces', { n: data.spaces.length })),
        h('div', { class: 'sp-hint' }, t('pf_sp_hint')),
        bar(rows.length, data.spaces.length, toggle),
        table(k, { key: 'spaces', cols: [t('pf_col_name'), t('pf_col_id'), t('pf_col_owner'), t('pf_col_members'), t('pf_col_agents'), t('pf_col_orgs'), ''], rows: rows.map(space), empty: t('pf_none') }));
    }
    const extra = tab === 'spaces' && data && !item ? create(data.accounts) : null;
    return h('section', { class: 'overview settings platform', 'data-k': 'platform' },
      h('header', {}, k.menuBtn(), h('div', {}, h('h2', {}, k.withIcon('shield', t('platform'), 18)), h('p', {}, t('platform_sub')))),
      h('nav', { class: 'sp-tabs', role: 'tablist', 'aria-label': t('platform') },
        ...PF_TABS.map(x => h('button', { class: `sp-tab ${x === tab ? 'on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(x === tab), 'data-k': `pf-tab-${x}`,
          onclick: () => { msg = null; d.go(x) } }, t(`pf_tab_${x}`)))),
      h('div', { class: 'scroll', role: 'tabpanel' },
        extra, body ?? h('div', { class: 'blank' }, t('ex_loading')),
        tab !== 'requests' && msg ? h('div', { class: msg.err ? 'sp-err' : 'sp-hint', role: 'status', 'data-k': 'pf-msg' }, msg.text) : null));
  }
  return { page, reset: () => { data = null; msg = null; drafts.clear(); Object.assign(q, { requests: '', accounts: '', spaces: '' }); archivedOn = false; Object.assign(made, { owner: '', name: '', id: '', idTouched: false }); sheet = null; d.pilots.reset() } };
}
