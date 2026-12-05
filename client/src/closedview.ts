// « Closed » of a space (Dec 2026: the flat list was a mega-list to scroll; v2 mock-up): a timeline
// of the last CLOSED_WEEKS weeks (left column on a wide screen, a band of week columns above the list when narrow) and
// the list grouped by week then by day, the last two weeks unfolded, older ones folded on one line. The timeline
// counts every closure (hub `closed.stats`: the loaded pages are only the most recent ones), shows which weeks the
// list has on screen and jumps to a week or a day on click (loading older pages when needed). Pure part: closed.ts.
import type { PublicThread } from '../../protocol/frames.ts';
import { CLOSED_WEEKS, type ClosedItem } from '../../protocol/closed.ts';
import { addDays, closures, dayKey, grouped, level, openByDefault, perDay, timeline, weekOf, type DayStat, type TimeWeek } from './closed.ts';
import { usdLabel } from './cost.ts';
import { lang } from './i18n.ts';
import type { UiKit } from './modules.ts';

export interface ClosedHost {
  /** The loaded Closed items of the space, most recent closure first, and their closing time. */
  items(space: string): PublicThread[];
  closedAt(f: PublicThread): number;
  threads(): Iterable<PublicThread>;
  /** The card of one closed conversation (main.ts: selection, unread, menu, long press). */
  row(f: PublicThread): HTMLElement;
  /** Infinite scroll: the sentinel (null at the end), the next page, the activity the loaded pages reach down to. */
  moreEl(space: string): HTMLElement | null;
  more(space: string): boolean;
  loadMore(space: string): void;
  cursorAt(space: string): number | null;
  /** Shown when nothing is closed. */
  empty(): string;
}

export interface ClosedModule {
  /** Timeline and grouped list (under the header and the filter, which main.ts draws). */
  body(space: string): HTMLElement[];
  /** After each render: follows the scroll (band of weeks on screen), finishes a pending jump. */
  after(app: HTMLElement): void;
  /** The view was left: the next entry asks the hub again. */
  left(): void;
}

const STATS_TTL = 5 * 60_000, RETRY_MS = 30_000;

export function closedModule(k: UiKit, host: ClosedHost): ClosedModule {
  const { h, t, tn, render } = k;
  const stats = new Map<string, { since: number; items: ClosedItem[]; at: number }>();
  const asking = new Set<string>(), tried = new Map<string, number>();
  let shown = '';
  const unfolded = new Map<number, boolean>();         // week start → unfolded by hand (or by a jump)
  let vis = new Set<number>();                         // week starts the list shows now
  let jump: { space: string; week: number; day: string | null } | null = null;
  const watched = new WeakSet<HTMLElement>();

  function ask(space: string) {
    if (asking.has(space)) return;
    asking.add(space); tried.set(space, Date.now());
    void k.request({ type: 'closed.stats', space }, 15_000).then(f => {
      asking.delete(space);
      if (f?.type === 'closed.stats') { stats.set(space, { since: f.since, items: f.items, at: Date.now() }); render(); }
    });
  }

  const usd = (n: number) => usdLabel(n, lang());
  const fmt = (at: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang(), o).format(at);
  const short = (at: number) => fmt(at, { day: 'numeric', month: 'short' });
  const range = (w: number) => `${short(w)} – ${short(addDays(w, 6))}`;
  const weekName = (w: number, now: number) => w === weekOf(now) ? t('cl_this_week') : w === addDays(weekOf(now), -7) ? t('cl_last_week') : t('cl_week_of', { d: short(w) });
  const sum = (days: Map<string, DayStat>, w: number) => {
    let n = 0, u = 0;
    for (let i = 0; i < 7; i++) { const d = days.get(dayKey(addDays(w, i))); if (d) { n += d.n; u += d.usd; } }
    return { n, usd: u };
  };
  const counts = (s: { n: number; usd: number }) => [h('b', {}, tn('cl_closed', s.n)), s.usd > 0 ? ` · ${usd(s.usd)}` : ''];
  const isOpen = (w: number, now: number) => unfolded.get(w) ?? openByDefault(w, now);

  function go(space: string, week: number, day: string | null) {
    unfolded.set(week, true);
    jump = { space, week, day };
    render();
  }

  /** One day cell of the timeline (a button when that day has closures: jumps to it). */
  function cell(space: string, d: TimeWeek['days'][number], max: number, week: number) {
    const cls = `cl-c lv${level(d.n, max)}${d.future ? ' fut' : ''}`;
    const tip = `${fmt(d.at, { weekday: 'long', day: 'numeric', month: 'long' })} · ${tn('cl_closed', d.n)}${d.usd > 0 ? ` · ${usd(d.usd)}` : ''}`;
    return d.n ? h('button', { class: cls, type: 'button', title: tip, 'aria-label': tip, 'data-k': `cl-c:${d.key}`, onclick: (e: Event) => { e.stopPropagation(); go(space, week, d.key); } })
      : h('span', { class: cls, title: d.future ? '' : tip, 'data-k': `cl-c:${d.key}` });
  }

  /** Wide: one row per week grouped by month, newest first. Narrow: a band of week columns, oldest left. */
  function time(space: string, tl: TimeWeek[]) {
    const max = Math.max(0, ...tl.flatMap(w => w.days.map(d => d.n)));
    const total = tl.reduce((a, w) => ({ n: a.n + w.n, usd: a.usd + w.usd }), { n: 0, usd: 0 });
    const head = h('div', { class: 'cl-th' }, `${t('cl_weeks', { n: CLOSED_WEEKS })} · ${tn('cl_closed', total.n)}${total.usd > 0 ? ` · ${usd(total.usd)}` : ''}`);
    const rows: HTMLElement[] = [];
    let month = '';
    for (const w of tl) {
      const m = fmt(w.start, { month: 'long' });
      if (m !== month) { month = m; rows.push(h('div', { class: 'cl-mo', 'data-k': `cl-mo:${w.start}` }, m)); }
      rows.push(h('div', { class: `cl-tw${vis.has(w.start) ? ' vis' : ''}`, 'data-tw': String(w.start), 'data-k': `cl-tw:${w.start}`, role: 'button', tabindex: 0,
        title: `${weekName(w.start, Date.now())} · ${range(w.start)}`, onclick: () => go(space, w.start, null), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && go(space, w.start, null) },
        h('span', { class: 'cl-dn' }, fmt(w.start, { day: 'numeric' })),
        h('span', { class: 'cl-cells' }, ...w.days.map(d => cell(space, d, max, w.start))),
        h('span', { class: 'cl-tn' }, ...(w.n ? counts(w) : ['—']))));
    }
    const band = [...tl].reverse();
    let prev = '';
    const col = (w: TimeWeek) => {
      const m = fmt(w.start, { month: 'short' }), label = m !== prev ? (prev = m) : '';
      return h('div', { class: `cl-bw${vis.has(w.start) ? ' vis' : ''}`, 'data-tw': String(w.start), 'data-k': `cl-bw:${w.start}`, role: 'button', tabindex: 0,
        title: `${weekName(w.start, Date.now())} · ${range(w.start)} · ${tn('cl_closed', w.n)}`, onclick: () => go(space, w.start, null), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && go(space, w.start, null) },
        h('span', { class: 'cl-cells' }, ...w.days.map(d => h('span', { class: `cl-c lv${level(d.n, max)}${d.future ? ' fut' : ''}` }))),
        h('span', { class: 'cl-bm' }, label));
    };
    return h('aside', { class: 'cl-time', 'data-k': 'cl-time', 'aria-label': t('cl_weeks', { n: CLOSED_WEEKS }) }, head,
      h('div', { class: 'cl-rows' }, ...rows),
      h('div', { class: 'cl-band', 'data-k': 'cl-band' }, ...band.map(col)));
  }

  function list(space: string, days: Map<string, DayStat>, now: number) {
    const items = host.items(space);
    const out: HTMLElement[] = [];
    for (const wk of grouped(items, host.closedAt)) {
      const open = isOpen(wk.start, now), s = sum(days, wk.start);
      const head = h('button', { class: 'cl-wh', type: 'button', 'aria-expanded': String(open), 'data-k': `cl-wh:${wk.start}`,
        onclick: () => { unfolded.set(wk.start, !open); render(); } },
        h('span', { class: 'cl-wn' }, weekName(wk.start, now)), h('span', { class: 'cl-wr' }, range(wk.start)), h('span', { class: 'cl-wc' }, ...counts(s)),
        k.icon(open ? 'chevronDown' : 'chevronRight', 14));
      const kids: HTMLElement[] = [head];
      if (open) for (const d of wk.days) {
        const ds = days.get(d.key) ?? { n: d.items.length, usd: 0 };
        kids.push(h('div', { class: 'cl-dh', 'data-k': `cl-d:${d.key}`, 'data-day': d.key },
          h('span', { class: 'cl-dw' }, fmt(d.at, { weekday: 'long', day: 'numeric' })), h('span', { class: 'cl-dc' }, ...counts(ds)), h('span', { class: 'cl-dl' })),
          ...d.items.map(host.row));
      }
      out.push(h('section', { class: `cl-wk${open ? ' open' : ''}`, 'data-wk': String(wk.start), 'data-k': `cl-wk:${wk.start}` }, ...kids));
    }
    return out;
  }

  function body(space: string): HTMLElement[] {
    const now = Date.now(), st = stats.get(space);
    // Asked on each entry, then again once stale; a failed answer is retried after a pause, not on every render.
    if (shown !== space) { shown = space; unfolded.clear(); vis = new Set(); ask(space); }
    else if ((!st || now - st.at > STATS_TTL) && now - (tried.get(space) ?? 0) > RETRY_MS) ask(space);
    const days = perDay(closures(st?.items, host.threads(), space).values());
    const weeks = list(space, days, now), more = host.moreEl(space);
    const empty = !weeks.length && !more ? h('div', { class: 'empty', 'data-k': 'empty' }, host.empty()) : null;
    return [h('div', { class: 'cl-body', 'data-k': 'cl-body' }, time(space, timeline(now, days)),
      h('div', { class: 'scroll cl-list', 'data-k': 'cl-list' }, ...weeks, empty, more))];
  }

  /** Weeks whose section crosses the visible part of the list: the band of the timeline follows them. */
  function track(list: HTMLElement, app: HTMLElement) {
    const box = list.getBoundingClientRect(), next = new Set<number>();
    for (const s of list.querySelectorAll<HTMLElement>(':scope > .cl-wk')) {
      const r = s.getBoundingClientRect();
      if (r.bottom > box.top + 1 && r.top < box.bottom - 1) next.add(Number(s.dataset.wk));
    }
    if (next.size === vis.size && [...next].every(x => vis.has(x))) return;
    vis = next;
    for (const el of app.querySelectorAll<HTMLElement>('[data-tw]')) el.classList.toggle('vis', vis.has(Number(el.dataset.tw)));
  }

  function after(app: HTMLElement) {
    const list = app.querySelector<HTMLElement>('.cl-list');
    if (!list) return;
    if (!watched.has(list)) {
      watched.add(list);
      let raf = 0;
      list.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; track(list, app); }); }, { passive: true });
    }
    if (jump && jump.space === shown) {
      const target = (jump.day ? list.querySelector<HTMLElement>(`[data-day="${jump.day}"]`) : null) ?? list.querySelector<HTMLElement>(`[data-wk="${jump.week}"]`);
      const reached = host.cursorAt(jump.space);
      if (target) {
        jump = null;
        list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
        target.classList.add('flash'); window.setTimeout(() => target.classList.remove('flash'), 1600);
      } else if (host.more(jump.space) && (reached === null || reached >= jump.week)) host.loadMore(jump.space); // older page needed
      else jump = null; // nothing closed that week: stay
    }
    track(list, app);
  }

  return { body, after, left: () => { shown = ''; jump = null; } };
}
