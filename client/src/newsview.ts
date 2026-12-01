// « What's new » (rules in client/src/news.ts, content in docs/news.md): the update pill that says what the new front
// brings (« 0.1.6 · 3 nouveautés · Voir » → dialog → Later / Reload) and the « briefling 0.1.6 · Nouveautés » link at the
// foot of the menu (version, build date and commit, then the history). When the served version.json carries no news
// (an older front) or nothing new, the pill stays « New version available · Reload » as before.
import { lang } from './i18n.ts';
import type { UiKit } from './modules.ts';
import { itemCount, newsSince, servedNews, type AppInfo, type NewsRelease } from './news.ts';

type Kit = Pick<UiKit, 'h' | 't' | 'tn' | 'icon' | 'render'>;

export function newsModule(kit: Kit, info: AppInfo, running: NewsRelease[], opts: { reload: () => void; details: boolean }) {
  const { h, t, tn, icon, render } = kit;
  let served: { version: string; fresh: NewsRelease[] } | null = null, open: 'update' | 'about' | null = null;
  const close = () => { open = null; render() };
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(lang() === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  function list(rel: NewsRelease[]): HTMLElement {
    const l = lang();
    return h('div', { class: 'news-list' }, ...rel.map(r => h('div', { class: 'news-rel' },
      h('div', { class: 'news-v' }, h('b', {}, t('nw_version', { v: r.version })), r.date ? h('span', {}, ` · ${day(r.date)}`) : null),
      h('ul', {}, ...r.items.map(i => h('li', {}, h('b', {}, i.title[l]), h('span', {}, ` — ${i.text[l]}`)))))));
  }

  function dialog(): HTMLElement {
    const upd = open === 'update' && served;
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } };
    const at = opts.details && info.at ? new Date(info.at) : null;
    const when = at ? at.toLocaleString(lang() === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : null;
    return h('div', { class: 'pal-wrap', 'data-k': 'news' }, h('div', { class: 'scrim', onclick: close }),
      h('div', { class: 'dlg news-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'nw-t', onkeydown: keys },
        h('h2', { id: 'nw-t' }, upd ? t('nw_title', { v: served!.version }) : 'briefling'),
        upd ? null : h('div', { class: 'news-cur', 'data-k': 'news-cur' }, t('nw_version', { v: info.version }),
          when ? ` · ${t('nw_built', { when })}` : null, opts.details && info.commit ? ' · ' : null, opts.details && info.commit ? h('code', {}, info.commit) : null),
        upd ? null : running.length ? h('div', { class: 'news-h' }, t('nw_history')) : h('div', { class: 'news-cur' }, t('nw_none')),
        list(upd ? served!.fresh : running),
        h('div', { class: 'dlg-btns' },
          h('button', { class: 'btn ghost', type: 'button', 'data-k': 'news-close', onclick: close }, upd ? t('later') : t('su_close')),
          upd ? h('button', { class: 'btn pri', type: 'button', 'data-k': 'news-reload', onclick: opts.reload }, t('update_reload')) : null)));
  }

  return {
    /** The served version.json once it differs from this front: keeps what it brings that this front lacks. */
    served(body: unknown) {
      const s = servedNews(body);
      const fresh = s ? newsSince(running, s.news) : [];
      served = s && fresh.length ? { version: s.version, fresh } : null;
    },
    /** The update pill (in the connection banner's place) once a new front is served. */
    pill(): HTMLElement {
      if (!served) return h('button', { class: 'netbar update', type: 'button', 'data-k': 'updatebar', onclick: opts.reload },
        icon('refresh', 14) as unknown as Node, h('span', {}, t('update_ready'), ' · ', h('b', {}, t('update_reload'))));
      return h('button', { class: 'netbar update', type: 'button', 'data-k': 'updatebar', onclick: () => { open = 'update'; render() } },
        icon('refresh', 14) as unknown as Node, h('span', {}, served.version, ' · ', tn('nw_count', itemCount(served.fresh)), ' · ', h('b', {}, t('su_see'))));
    },
    /** « briefling 0.1.6 · What's new », at the foot of the menu. */
    foot(): HTMLElement {
      return h('button', { class: 'linkbtn foot-ver', type: 'button', 'data-k': 'about', onclick: () => { open = 'about'; render() } },
        t('nw_foot', { v: info.version }));
    },
    dialog(): HTMLElement | null { return open ? dialog() : null },
  };
}
