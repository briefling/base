// Pilot requests of the platform admin (hub/src/pilotadmin.ts), tab Requests of the Platform page: the sign-ups of the
// public form, newest first, each with « Accept » = its account invited by e-mail (or found) and validated, so
// it creates its own spaces. Loaded when the page opens; the hub refuses anyone but a global admin.
import type { HubFrame, PilotRequest } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';
import { matches, table } from './pftable.ts';

type Pilots = Extract<HubFrame, { type: 'pilots' }>;

export function pilotsModule(k: UiKit) {
  const { h, t, render, request } = k;
  let list: PilotRequest[] | null = null, loading = false, busy: string | null = null, msg: { err: boolean; text: string } | null = null;

  async function load() {
    if (loading) return;
    loading = true;
    const r = await request({ type: 'pilots.list' }, 8000) as Pilots | null;
    loading = false;
    if (r?.type === 'pilots') { list = r.list; render() }
  }
  async function accept(p: PilotRequest) {
    busy = p.id; msg = null; render();
    const r = await request({ type: 'pilots.accept', id: p.id }, 15000, true) as Pilots | Extract<HubFrame, { type: 'error' }> | null;
    busy = null;
    if (r?.type === 'pilots') { list = r.list; msg = { err: false, text: t(r.accepted?.result === 'invited' ? 'pilot_invited' : 'pilot_validated', { email: p.email }) } }
    else msg = { err: true, text: k.errText(r?.type === 'error' ? r.code : 'timeout') };
    render();
  }
  const status = (p: PilotRequest) => p.status === 'accepted' ? t('pilot_accepted') : p.status === 'qualified' ? t('pilot_qualified') : t('pilot_to_qualify');

  /** The Requests tab (client/src/platformview.ts gives the search): a table, the open requests first, then the accepted
   *  ones (the last five without a search, every match with one); null while nothing came back. */
  function el(q: string, bar: (shown: number, total: number) => HTMLElement): HTMLElement | null {
    if (list === null) { void load(); return null }
    const hit = (p: PilotRequest) => matches(q, [p.name, p.company, p.email, p.role]);
    const open = list.filter(p => p.status !== 'accepted' && hit(p)), done = list.filter(p => p.status === 'accepted' && hit(p));
    const shown = [...open, ...(q.trim() ? done : done.slice(0, 5))];
    const row = (p: PilotRequest) => h('tr', { 'data-k': `pilot-row-${p.id}` }, // unique keys: the render morph pairs nodes by data-k
      h('td', { class: 'pf-strong' }, p.name), h('td', {}, p.company), h('td', {}, p.email), h('td', {}, p.role), h('td', {}, p.teamSize), h('td', {}, p.agents.join(', ')),
      h('td', {}, status(p)),
      // a tag in place of the button (an element either way: the render morph keeps a node it is not given a twin for)
      h('td', { class: 'pf-act' }, p.status === 'accepted' ? h('span', { class: 'sp-tag', 'data-k': `pilot-done-${p.id}` }, t('pilot_accepted')) : h('button', { class: 'btn', 'data-k': `pilot-accept-${p.id}`, disabled: busy !== null, onclick: () => void accept(p) },
        busy === p.id ? t('pilot_accepting') : t('pilot_accept'))));
    return h('section', { class: 'ov-block', 'data-k': 'pilots' },
      h('div', { class: 'group label' }, t('pilot_requests', { n: list.filter(p => p.status !== 'accepted').length })),
      h('div', { class: 'sp-hint' }, t('pilot_hint')),
      bar(shown.length, list.length),
      table(k, { key: 'requests', cols: [t('pf_col_name'), t('pf_col_company'), t('pf_col_email'), t('pf_col_role'), t('pf_col_team'), t('pf_col_agents'), t('pf_col_status'), ''],
        rows: shown.map(row), empty: list.length ? t('pf_none') : t('pilot_none') }),
      msg ? h('div', { class: msg.err ? 'sp-err' : 'sp-hint', role: 'status' }, msg.text) : null);
  }
  return { el, reset: () => { list = null; msg = null } };
}
