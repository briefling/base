// « GitHub Project » block of the space Settings (Work tab, module board), its admins: the attached Project and the
// poller's last read, and the field to attach one (its URL, or org + number). Saves on its own (`ghproject.save`,
// checked on GitHub by the hub: hub/src/ghproject.ts), apart from the page's save bar.
import type { HubFrame } from '../../protocol/frames.ts';
import { parseProject, projectText, type GhProjectState } from '../../protocol/ghproject.ts';
import type { UiKit } from './modules.ts';

/** What the field would send, or why not. */
export function projectSave(text: string): { ok: true; owner: string; number: number } | { ok: false; err: 'gp_bad' | 'gp_user' } {
  const p = parseProject(text);
  return p === 'user' ? { ok: false, err: 'gp_user' } : p ? { ok: true, ...p } : { ok: false, err: 'gp_bad' };
}

export function ghprojectModule(k: UiKit, onChange: (space: string, project: GhProjectState | null) => void) {
  const { h, t, render, request, errText, ago } = k;
  const st = new Map<string, GhProjectState | null>();
  let asked = '', form: { space: string; text: string } | null = null;
  let busy = false, msg: { err: boolean; text: string } | null = null;
  async function load(space: string) {
    const r = await request({ type: 'ghproject.get', space }, 8000) as Extract<HubFrame, { type: 'ghproject.state' }> | null;
    if (r) st.set(space, r.project);
    render();
  }
  async function send(space: string, f: { type: string; [k: string]: unknown }, ok: 'gp_saved' | 'gp_deleted') {
    busy = true; msg = null; render();
    // Queued to the GitHub Lambda: the check, the write and a first read of the Project (a large one takes a few seconds).
    const r = await request({ ...f, space }, 30000, true) as HubFrame | null;
    busy = false;
    if (!r) msg = { err: true, text: t('gp_timeout') };
    else if (r.type === 'error') msg = { err: true, text: errText(r.code) };
    else if (r.type === 'ghproject.state') { st.set(space, r.project); form = null; msg = { err: false, text: t(ok) }; onChange(space, r.project); }
    render();
  }
  return {
    /** The attached Project (null = none, undefined = not read yet), read on first ask: the Forge card's summary. */
    state(space: string): GhProjectState | null | undefined {
      if (!st.has(space) && asked !== space) { asked = space; form = null; msg = null; void load(space); }
      return st.get(space);
    },
    /** The block of the Settings' Work tab, for `space`. `orgs`: null = a global admin (any org), else the orgs a global
     *  admin validated for this space (a space admin attaches a Project of these only; none = read-only). */
    el(space: string, orgs: string[] | null): HTMLElement {
      if (asked !== space) { asked = space; form = null; msg = null; void load(space); }
      const head = h('div', { class: 'group label' }, t('gp_section'));
      if (!st.has(space)) return h('section', { class: 'ov-block sp-gp', 'data-k': 'sp-gp' }, head, h('div', { class: 'sp-hint' }, t('rt_loading')));
      const cur = st.get(space) ?? null;
      const f = form?.space === space ? form : (form = { space, text: cur ? projectText(cur) : '' });
      const status = cur ? h('div', { class: 'sp-field', 'data-k': 'gp-status' },
        h('span', { class: `sp-tag ${cur.error ? 'expired' : 'ok'}` }, t(cur.error ? 'gp_not_installed' : cur.at ? 'gp_attached' : 'gp_pending')), ' ',
        h('a', { href: cur.url ?? projectText(cur), target: '_blank', rel: 'noopener' }, cur.title ?? `${cur.owner} #${cur.number}`),
        cur.at ? h('span', { class: 'sp-me' }, t('gh_read', { ago: ago(cur.at) })) : null)
        : h('div', { class: 'sp-hint', 'data-k': 'gp-none' }, t('gp_none'));
      const ro = !!orgs && !orgs.length;
      const input = h('input', { type: 'url', spellcheck: 'false', 'data-k': 'gp-url', 'aria-label': t('gp_section'), placeholder: 'https://github.com/orgs/acme/projects/2', readonly: ro,
        oninput: (e: Event) => { form = { space, text: (e.target as HTMLInputElement).value }; msg = null; render(); } }) as HTMLInputElement;
      input.value = f.text;
      const save = () => {
        const p = projectSave(f.text);
        if (!p.ok) { msg = { err: true, text: t(p.err) }; render(); return; }
        void send(space, { type: 'ghproject.save', owner: p.owner, number: p.number }, 'gp_saved');
      };
      return h('section', { class: 'ov-block sp-gp', 'data-k': 'sp-gp' }, head, status,
        h('div', { class: 'sp-field' }, input, h('div', { class: 'sp-hint', 'data-k': 'gp-hint' }, t('gp_hint'),
          orgs ? ` ${orgs.length ? t('gp_orgs_only', { orgs: orgs.join(', ') }) : t('gp_global')}` : '')),
        ro ? null : h('div', { class: 'sp-actions' },
          msg ? h('span', { class: msg.err ? 'err sp-err' : 'sp-notice', role: 'status', 'data-k': 'gp-msg' }, msg.text) : null,
          cur ? h('button', { class: 'btn ghost', type: 'button', 'data-k': 'gp-delete', disabled: busy, onclick: () => { if (confirm(t('gp_delete_confirm'))) void send(space, { type: 'ghproject.delete' }, 'gp_deleted'); } }, t('gp_delete')) : null,
          h('button', { class: 'btn pri', type: 'button', 'data-k': 'gp-save', disabled: busy, onclick: save }, t(busy ? 'gp_checking' : cur ? 'gp_replace' : 'gp_attach'))));
    },
  };
}
