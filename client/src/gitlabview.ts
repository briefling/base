// « GitLab » block of the space Settings (Work tab), its admins: connected or not, the token's kind, scopes, expiry and
// last rotation by the hub, the projects, and the form (token, base URL on a standalone server, projects). Saves on its
// own (`gitlab.save`, checked on GitLab by the hub: hub/src/gitlab.ts), apart from the page's save bar. The token typed
// is sent once and never shown again: the hub returns only the status (protocol/gitlab.ts).
import type { HubFrame } from '../../protocol/frames.ts';
import { GITLAB_COM, gitlabBase, gitlabPaths, gitlabReadOnly, type GitlabStatus } from '../../protocol/gitlab.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';

/** Level names GitLab uses (10 guest … 50 owner). */
const LEVEL: Record<number, Key> = { 10: 'gl_lvl_guest', 15: 'gl_lvl_planner', 20: 'gl_lvl_reporter', 30: 'gl_lvl_developer', 40: 'gl_lvl_maintainer', 50: 'gl_lvl_owner' };

/** Text of a save's refusal: the project in question when GitLab refused one. */
export function gitlabErr(t: UiKit['t'], errText: UiKit['errText'], code: string, detail?: string): string {
  return code === 'gitlab_repo' && detail ? t('err_gitlab_repo_named', { repo: detail }) : errText(code);
}

/** What the form would send, or the line to show instead (bad URL, bad project line). */
export function gitlabSave(form: { token: string; base: string; repos: string; insecure?: boolean }, anyBase: boolean, cur: GitlabStatus | null):
  { ok: true; frame: { token?: string; base?: string; insecure?: boolean; repos: string[] } } | { ok: false; err: 'base' | 'token' | 'repos'; bad?: string } {
  const base = anyBase && form.base.trim() ? gitlabBase(form.base) : anyBase ? cur?.base ?? GITLAB_COM : GITLAB_COM;
  if (!base) return { ok: false, err: 'base' };
  const { paths, bad } = gitlabPaths(form.repos, base);
  if (bad.length) return { ok: false, err: 'repos', bad: bad[0] };
  const token = form.token.trim();
  if (!token && (!cur || cur.base !== base)) return { ok: false, err: 'token' };
  // insecure sent only when it changes (a space admin's save keeps a global admin's choice)
  const insecure = !!form.insecure, was = !!cur?.insecure && cur.base === base;
  return { ok: true, frame: { ...(token ? { token } : {}), ...(anyBase ? { base } : {}), ...(anyBase && insecure !== was ? { insecure } : {}), repos: paths } };
}

export function gitlabModule(k: UiKit, globalAdmin: () => boolean) {
  const { h, t, render, request, errText } = k;
  const st = new Map<string, { status: GitlabStatus | null; anyBase: boolean }>();
  let asked = '', form: { space: string; token: string; base: string; repos: string; insecure: boolean } | null = null;
  let busy = false, msg: { err: boolean; text: string } | null = null;
  const formOf = (space: string) => {
    const s = st.get(space)?.status ?? null;
    return form?.space === space ? form : (form = { space, token: '', base: s?.base ?? '', repos: (s?.repos ?? []).map(r => r.path).join('\n'), insecure: !!s?.insecure });
  };
  async function load(space: string) {
    asked = space;
    const r = await request({ type: 'gitlab.get', space }, 8000) as Extract<HubFrame, { type: 'gitlab.state' }> | null;
    if (r) st.set(space, { status: r.status, anyBase: r.anyBase });
    render();
  }
  async function send(space: string, f: { type: string; [k: string]: unknown }, ok: Key) {
    busy = true; msg = null; render();
    // The hub calls GitLab once per project: up to ~10 s on a slow instance.
    const r = await request({ ...f, space }, 25000, true) as HubFrame | null;
    busy = false;
    if (!r) msg = { err: true, text: t('gl_err_timeout') };
    else if (r.type === 'error') msg = { err: true, text: gitlabErr(t, errText, r.code, r.detail) };
    else if (r.type === 'gitlab.state') { st.set(space, { status: r.status, anyBase: r.anyBase }); form = null; msg = { err: false, text: t(ok) }; }
    render();
  }
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(document.documentElement.lang || undefined);
  const reading = new Set<string>();
  return {
    /** The space's connected projects (paths), read once when first asked (memory import picker); [] until then. */
    repos(space: string): string[] {
      const s = st.get(space);
      if (!s && !reading.has(space)) {
        reading.add(space);
        void request({ type: 'gitlab.get', space }, 8000).then(r => {
          const g = r as Extract<HubFrame, { type: 'gitlab.state' }> | null;
          if (g?.type === 'gitlab.state') { st.set(space, { status: g.status, anyBase: g.anyBase }); render(); }
          else reading.delete(space);
        });
      }
      return (s?.status?.repos ?? []).map(r => r.path);
    },
    /** The connection (null = none, undefined = not read yet), read on first ask: the Forge card's summary. */
    state(space: string): GitlabStatus | null | undefined {
      if (!st.has(space) && asked !== space) { asked = space; form = null; msg = null; void load(space); }
      return st.get(space)?.status;
    },
    /** The block of the Settings' Work tab, for `space`. */
    el(space: string): HTMLElement {
      if (asked !== space) { asked = space; form = null; msg = null; void load(space); }
      const s = st.get(space);
      const head = h('div', { class: 'group label' }, t('gl_section'));
      if (!s) return h('section', { class: 'ov-block sp-gl', 'data-k': 'sp-gl' }, head, h('div', { class: 'sp-hint' }, t('rt_loading')));
      const cur = s.status, f = formOf(space);
      const set = (g: Partial<typeof f>) => { form = { ...f, ...g }; msg = null; render(); };
      const status = cur ? h('div', { class: 'sp-field gl-status', 'data-k': 'gl-status' },
        h('div', {}, h('span', { class: `sp-tag ${cur.alert ? 'expired' : 'ok'}` }, t(cur.alert ? 'gl_to_replace' : 'gl_connected')), ' ',
          t('gl_as', { kind: t(`gl_kind_${cur.kind}` as Key), user: cur.user, base: new URL(cur.base).host }),
          cur.insecure ? h('span', { class: 'sp-tag expired', 'data-k': 'gl-insecure-tag' }, t('gl_insecure_tag')) : null),
        h('div', { class: 'sp-hint', 'data-k': 'gl-scopes' }, t('gl_scopes', { scopes: cur.scopes?.join(', ') || t('gl_unknown') }),
          gitlabReadOnly(cur.scopes) ? ` · ${t('gl_readonly')}` : ''),
        h('div', { class: 'sp-hint', 'data-k': 'gl-expiry' }, cur.expiresAt ? t('gl_expires', { day: day(cur.expiresAt) }) : t('gl_no_expiry'),
          ' · ', cur.rotatedAt ? t('gl_rotated', { day: new Date(cur.rotatedAt).toLocaleDateString(document.documentElement.lang || undefined) }) : t('gl_never_rotated')),
        cur.alert ? h('div', { class: 'err sp-err', role: 'status', 'data-k': 'gl-alert' }, t('gl_alert', { why: errText(cur.alert.code) })) : null,
        cur.repos.length ? h('ul', { class: 'gl-repos' }, ...cur.repos.map(r => h('li', {}, h('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.path),
          LEVEL[r.level] ? h('span', { class: 'sp-me' }, ` · ${t(LEVEL[r.level])}`) : null))) : null)
        : h('div', { class: 'sp-hint', 'data-k': 'gl-none' }, t('gl_none'));
      const token = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-k': 'gl-token', 'aria-label': t('gl_token'),
        placeholder: cur ? t('gl_token_keep') : 'glpat-…', oninput: (e: Event) => set({ token: (e.target as HTMLInputElement).value }) }) as HTMLInputElement;
      token.value = f.token;
      const base = s.anyBase ? h('input', { type: 'url', 'data-k': 'gl-base', 'aria-label': t('gl_base'), placeholder: GITLAB_COM, readonly: !globalAdmin(),
        oninput: (e: Event) => set({ base: (e.target as HTMLInputElement).value }) }) as HTMLInputElement : null;
      if (base) base.value = f.base;
      // Not checking the instance's certificate: on that instance's calls only, a global admin's choice, warned.
      const insecure = s.anyBase ? h('label', { class: `sp-row sp-mode ${f.insecure ? '' : 'off'}` },
        h('input', { type: 'checkbox', 'data-k': 'gl-insecure', checked: f.insecure, disabled: !globalAdmin(), onchange: (e: Event) => set({ insecure: (e.target as HTMLInputElement).checked }) }),
        h('span', { class: 'sp-name' }, h('b', {}, t('gl_insecure')), h('span', { class: 'sp-desc' }, t('gl_insecure_desc')))) : null;
      const insecureWarn = s.anyBase && f.insecure ? h('div', { class: 'err sp-err', role: 'status', 'data-k': 'gl-insecure-warn' }, t('gl_insecure_warn')) : null;
      const repos = h('textarea', { rows: 3, spellcheck: 'false', 'data-k': 'gl-repos', 'aria-label': t('gl_repos'), placeholder: 'group/subgroup/project',
        oninput: (e: Event) => set({ repos: (e.target as HTMLTextAreaElement).value }) }) as HTMLTextAreaElement;
      repos.value = f.repos;
      const save = () => {
        const p = gitlabSave(f, s.anyBase, cur);
        if (!p.ok) { msg = { err: true, text: p.err === 'repos' ? t('gl_bad_repo', { line: p.bad! }) : t(p.err === 'base' ? 'err_gitlab_base' : 'gl_need_token') }; render(); return; }
        void send(space, { type: 'gitlab.save', ...p.frame }, 'gl_saved');
      };
      return h('section', { class: 'ov-block sp-gl', 'data-k': 'sp-gl' }, head, status,
        h('div', { class: 'sp-field' }, h('label', { class: 'label' }, t('gl_token')), token, h('div', { class: 'sp-hint' }, t('gl_token_hint'))),
        base ? h('div', { class: 'sp-field' }, h('label', { class: 'label' }, t('gl_base')), base, h('div', { class: 'sp-hint' }, t('gl_base_hint')), insecure, insecureWarn) : null,
        h('div', { class: 'sp-field' }, h('label', { class: 'label' }, t('gl_repos')), repos, h('div', { class: 'sp-hint' }, t('gl_repos_hint'))),
        h('div', { class: 'sp-actions' },
          msg ? h('span', { class: msg.err ? 'err sp-err' : 'sp-notice', role: 'status', 'data-k': 'gl-msg' }, msg.text) : null,
          cur ? h('button', { class: 'btn ghost', type: 'button', 'data-k': 'gl-delete', disabled: busy, onclick: () => { if (confirm(t('gl_delete_confirm'))) void send(space, { type: 'gitlab.delete' }, 'gl_deleted'); } }, t('gl_delete')) : null,
          h('button', { class: 'btn pri', type: 'button', 'data-k': 'gl-save', disabled: busy, onclick: save }, t(busy ? 'gl_checking' : cur ? 'gl_save' : 'gl_connect'))));
    },
  };
}
