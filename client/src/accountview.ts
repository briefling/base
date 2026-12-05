// « My account »: the menu's foot keeps one row for the person (avatar, name, function; the whole row
// opens this dialog), the connection state and What's new. Everything else of the old foot lives here, in tabs:
// Profile (the profile form of client/src/loginview.ts), My agents (client/src/myagentsview.ts, only for whoever may
// invite one), Preferences (theme, language, this device's alerts, the notification trace, relaunch the tutorial) and
// Log out. A dialog in `.pal-wrap` (it scrolls on a phone), not a full-screen view. main.ts builds it on first use.
import type { Lang } from './i18n.ts';
import type { UiKit } from './modules.ts';

export type AccountTab = 'profile' | 'agents' | 'prefs' | 'logout';
export const ACCOUNT_TABS: readonly AccountTab[] = ['profile', 'agents', 'prefs', 'logout'];
/** The tabs shown: My agents only for whoever may invite an agent (a space admin, an account that creates its spaces). */
export const accountTabs = (agents: boolean): AccountTab[] => ACCOUNT_TABS.filter(x => x !== 'agents' || agents);

type Kit = Pick<UiKit, 'h' | 't' | 'icon' | 'render' | 'personName'>;
export interface AccountDeps {
  me(): string;
  /** My sign-in address (tokens.ts `loginOf`): the name shown while I have no space, null = unknown. */
  login(): string | null;
  role(): string;
  /** My avatar (photo or coloured initial). */
  avatar(): HTMLElement;
  /** The tab « My agents » is offered. */
  agentsOk(): boolean;
  /** Own profile form (loginview.ts): started when its tab shows, dropped when it goes. */
  profile: { start(): void; drop(): void; form(): HTMLElement[] };
  /** « My agents » (myagentsview.ts): load on show, its body in the tab. */
  agents: { load(): void; panel(): HTMLElement[] };
  themeSwitch(): HTMLElement;
  lang(): Lang;
  setLang(l: Lang): void;
  /** This device's alerts switch (same as the bell's menu). */
  alertsSwitch(): HTMLElement;
  /** The notification trace's button (client/src/notiftraceview.ts). */
  traceBtn(): HTMLElement;
  /** « Relaunch the tutorial »: offered once I am in a space. */
  canRestart(): boolean;
  restart(): void;
  logout(): void;
  /** Closes the phone's drawer before the dialog shows. */
  closeDrawer(): void;
}

export function accountModule(k: Kit, d: AccountDeps) {
  const { h, t, render } = k;
  let open = false, tab: AccountTab = 'profile';

  function go(x: AccountTab) {
    if (x === tab) return;
    if (tab === 'profile') d.profile.drop();
    tab = x;
    if (x === 'profile') d.profile.start();
    if (x === 'agents') d.agents.load();
    render();
    (document.querySelector(`[data-k="acct-tab-${x}"]`) as HTMLElement | null)?.focus();
  }
  function show(x: AccountTab = 'profile') {
    open = true; tab = x; d.closeDrawer();
    if (x === 'profile') d.profile.start();
    if (x === 'agents') d.agents.load();
    render();
    if (x === 'profile') (document.getElementById('me-input') as HTMLInputElement | null)?.select();
  }
  function close() { if (!open) return; open = false; if (tab === 'profile') d.profile.drop(); render(); }
  // Escape closes it wherever the focus is, unless a dialog above it (the notification trace) took the key.
  document.addEventListener('keydown', e => { if (open && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); } });

  /** The foot's row: avatar, name, function; one button. Always opens: an account with no space yet (no name, the hub
   *  keeps names per space) still reaches its preferences and Log out, its sign-in address standing for the name. */
  function foot(): HTMLElement {
    const name = k.personName(d.me()) ?? d.login(), role = d.role();
    return h('button', { class: 'me-row', type: 'button', 'data-k': 'acct-open', title: t('acct_title'), 'aria-haspopup': 'dialog', onclick: () => show() },
      d.avatar(),
      h('span', { class: 'me-who' }, h('span', { class: 'me-name' }, name ?? '…'), role ? h('span', { class: 'me-role' }, role) : null));
  }

  function prefs(): HTMLElement[] {
    const l = d.lang();
    const lb = (x: Lang, text: string) => h('button', { class: l === x ? 'on' : '', type: 'button', lang: x, 'data-k': `acct-lang-${x}`, 'aria-pressed': String(l === x), onclick: () => { if (d.lang() !== x) d.setLang(x); } }, text);
    const row = (label: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'acct-pref' }, h('div', { class: 'label' }, label), ...kids);
    return [
      row(t('theme'), d.themeSwitch()),
      row(t('acct_lang'), h('div', { class: 'theme', role: 'group', 'aria-label': t('acct_lang') }, lb('en', 'English'), lb('fr', 'Français'))),
      row(t('nh_title'), d.alertsSwitch(), d.traceBtn()),
      d.canRestart() ? row(t('fs_title'), h('button', { class: 'btn', type: 'button', 'data-k': 'fs-restart', onclick: () => { close(); d.restart(); } }, t('fs_restart'))) : null,
    ].filter((x): x is HTMLElement => !!x);
  }

  function dialog(): HTMLElement | null {
    if (!open) return null;
    const tabs = accountTabs(d.agentsOk());
    if (!tabs.includes(tab)) tab = 'profile';
    const label: Record<AccountTab, string> = { profile: t('acct_profile'), agents: t('ma_title'), prefs: t('acct_prefs'), logout: t('acct_logout') };
    const body = tab === 'profile' ? d.profile.form()
      : tab === 'agents' ? d.agents.panel()
      : tab === 'prefs' ? prefs()
      : [h('div', { class: 'sp-hint' }, t('acct_logout_hint')),
        h('div', { class: 'dlg-btns' }, h('button', { class: 'btn pri', type: 'button', 'data-k': 'logout', onclick: () => { close(); d.logout(); } }, t('logout')))];
    // Keyboard: arrows move along the tabs (WAI-ARIA tabs pattern).
    const keys = (e: KeyboardEvent) => {
      const i = tabs.indexOf(tab), n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (n) { e.preventDefault(); go(tabs[(i + n + tabs.length) % tabs.length]); }
    };
    return h('div', { class: 'pal-wrap', 'data-k': 'account' },
      h('div', { class: 'scrim', onclick: close }),
      h('div', { class: 'dlg acct-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'acct-t' },
        h('div', { class: 'acct-top' }, h('h2', { id: 'acct-t' }, t('acct_title')),
          h('button', { class: 'btn ic', type: 'button', 'data-k': 'acct-close', title: t('su_close'), 'aria-label': t('su_close'), onclick: close }, k.icon('x', 16) as unknown as Node)),
        h('div', { class: 'acct-tabs', role: 'tablist', 'aria-label': t('acct_title'), onkeydown: keys },
          ...tabs.map(x => h('button', { class: `acct-tab${x === tab ? ' on' : ''}`, type: 'button', role: 'tab', id: `acct-tab-${x}`, 'data-k': `acct-tab-${x}`,
            'aria-selected': String(x === tab), 'aria-controls': 'acct-panel', tabindex: x === tab ? '0' : '-1', onclick: () => go(x) }, label[x]))),
        h('div', { class: `acct-panel acct-${tab}`, id: 'acct-panel', role: 'tabpanel', 'aria-labelledby': `acct-tab-${tab}`, 'data-k': tab === 'agents' ? 'myagents' : `acct-${tab}` }, ...body)));
  }

  return { foot, dialog, show, close, on: () => open, tab: () => tab };
}
