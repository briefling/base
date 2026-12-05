// « Recents »: the topics of a space on a rail, their threads as branches (client/src/recents.ts), shown by the Bar's
// Topics tab (client/src/barview.ts; the Recents button and its pane were removed: same tree twice).
// Also the flat list ⌘K shows while nothing is typed and the Now view. Same UiKit as the
// module views, plus what only main.ts knows (thread states, unread marks, how a conversation opens).
import type { PublicThread } from '../../protocol/frames.ts';
import { nowTree, parseFilter, RECENTS_FILTERS, rowClass, recentsFlat, recentsTags, recentsTree, recentsUnread, tagHue, tagTerms, tagsOf, toggleTag, type FlatRecent, type RecentRow, type RecentsFilter } from './recents.ts';
import { topicName } from './lounge.ts';
import { cur } from './patch.ts';
import type { RowMark } from './spawned.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';

/** What main.ts lends the pane besides the kit. */
export interface RecentsHost {
  threads(): Iterable<PublicThread>;
  unread(f: PublicThread): boolean;
  /** State mark of the feed's checklist (done, in progress, my turn, idle), from the state as shown. */
  mark(f: PublicThread): RowMark;
  /** Moving now as shown: in progress, my turn, waiting. */
  active(f: PublicThread): boolean;
  /** « For me » (recents.ts `concernsMe`): my turn, my topic, I wrote in it or was @mentioned. */
  forMe(f: PublicThread): boolean;
  /** The words of a thread line of the feed (« Your turn », « Milan working »), null = none. */
  label(f: PublicThread): HTMLElement | null;
  /** Full state, for the tooltip of a mark. */
  say(f: PublicThread): string;
  /** Opens the conversation where it lives (a topic in the Lounge, a thread next to it). */
  go(f: PublicThread): void;
  /** The new-topic composer of the space (a topic without a Bar message: « + Topic » lived in « Topics only »). */
  newTopic(space: string): void;
  sel(): string | null;
  narrow(): boolean;
  /** More thread pages to load in the space, and the request of the next one. */
  more(space: string): boolean;
  loadMore(space: string): void;
}

export interface RecentsModule {
  /** The Bar's Topics tab (and the list pane of a space whose « general » module is off): the tree with its filters. */
  inline(space: string): HTMLElement[];
  /** After a render: pages more threads when the bottom of the list shows. */
  watch(): void;
  /** ⌘K with nothing typed: the rows, then their list. */
  flat(space: string | undefined, limit?: number): FlatRecent[];
  /** The Now view: the tree of every space, Active only, my turns first (client/src/recents.ts `nowTree`). */
  nowEl(o: NowHooks): HTMLElement;
  /** `keys`: the ⌘1…9 hint of each row (⌘K only: the switcher's rows open on release). */
  flatEl(items: FlatRecent[], sel: number, pick: (i: number) => void, hover: (i: number) => void, allSpaces: boolean, keys?: boolean, label?: string): HTMLElement;
}

/** What only the Now list adds to a row (main.ts): its owner's turn, the card's chips and its menu. */
export interface NowHooks {
  /** My turn (turnof.ts `myTurn`): bold, and its branch first. */
  mine(f: PublicThread): boolean;
  /** The spaces I muted (client/src/mute.ts): only my turns of them show. */
  muted?: ReadonlySet<string>;
  /** Lines under a thread's title: board column, « Holds a slot », « I am waiting for: … » (none = nothing). */
  extra(f: PublicThread): (Node | null)[];
  /** Hover menu of the row (Pin, Release), and the long-press attributes of the phone. */
  menu(f: PublicThread): HTMLElement | null;
  press(f: PublicThread): Record<string, unknown>;
  /** Shown above the tree (exchanges due to a lead), and the line when nothing is there at all. */
  top: HTMLElement | null;
}

/** ⌘ on Apple keyboards, Ctrl elsewhere (the shortcut accepts both). */
const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl ';
const FILTER_LABEL: Record<RecentsFilter, Key> = { all: 'rct_f_all', mine: 'rct_f_mine', active: 'rct_f_active', unread: 'rct_f_unread' };
/** The filter of each list, remembered per device: the Bar's Topics has one, Now has its own (Active
 *  by default, its view before the filters). */
const FLT_KEY = { rc: 'briefling.rcFilter', now: 'briefling.nowFilter' } as const;
const loadFilter = (k: keyof typeof FLT_KEY, fallback: RecentsFilter) => { try { return parseFilter(localStorage.getItem(FLT_KEY[k]), fallback); } catch { return fallback; } };
const saveFilter = (k: keyof typeof FLT_KEY, x: RecentsFilter) => { try { localStorage.setItem(FLT_KEY[k], x); } catch { /* storage off */ } };
/** Rows drawn per page of a list (665 rows cost 171 ms per render on a throttled phone, and every hub
 *  frame re-renders, so the scroll stuttered). The filters still run on the whole list: only the drawing is windowed,
 *  and the window grows by a page when its end comes near (the `rc-more` sentinel, `watch()`). */
export const RC_PAGE = 80;

export function recentsModule(k: UiKit, host: RecentsHost): RecentsModule {
  const { h, t, tn, icon, render, ago, spaceName } = k;
  // One filter state per list: `rc` = the Bar's Topics, `now` = Now (every space).
  const F = { rc: { filter: loadFilter('rc', 'all'), q: '' }, now: { filter: loadFilter('now', 'active'), q: '' } };
  // Now's space filter: '' = every space, else one space only (its « À toi » included), per device.
  const NOW_SPACE = 'briefling.nowSpace';
  let nowSpace = (() => { try { return localStorage.getItem(NOW_SPACE) ?? ''; } catch { return ''; } })();
  const setNowSpace = (s: string) => { nowSpace = s; try { localStorage.setItem(NOW_SPACE, s); } catch { /* storage off */ } render(); };
  let obs: IntersectionObserver | null = null;
  // The window of each list, back to one page when what it shows changes (space, filter, search, tags).
  const win = { rc: { key: '', n: RC_PAGE }, now: { key: '', n: RC_PAGE } };
  const windowed = <T>(k: keyof typeof win, key: string, rows: T[]) => {
    const w = win[k];
    if (w.key !== key) { w.key = key; w.n = RC_PAGE; }
    return rows.length > w.n ? rows.slice(0, w.n) : rows;
  };
  const opts = (filter: RecentsFilter, q: string) => ({ filter, q, unread: host.unread, active: host.active, mine: host.forMe });

  /** Round node of a row: a topic is its bubble in a ring, a thread the feed's state mark. */
  const node = (f: PublicThread, cls: string) => f.kind === 'topic'
    ? h('span', { class: `rc-n rc-topic ${cls}` }, icon('messageCircle', 12) as unknown as Node)
    : h('span', { class: `rc-n fc-mark m-${host.mark(f)} ${cls}`, role: 'img', 'aria-label': host.say(f), title: host.say(f) },
      ...(host.mark(f) === 'later' ? [icon('later', 13) as unknown as Node] : host.mark(f) === 'archived' ? [icon('archive', 13) as unknown as Node] : []));  // Later = the clock of its entry, archived = the archive box
  /** Lines of the graph: classes only (no inline style: the CSP refuses it), one column per depth. */
  const gutter = (r: RecentRow, first: boolean) => h('span', { class: `rc-g g${r.depth}`, 'aria-hidden': 'true' },
    ...r.rails.map(c => h('span', { class: `rc-v c${c}` })),
    r.depth === 0 && !first ? h('span', { class: 'rc-up c0' }) : null,
    r.depth > 0 ? h('span', { class: `rc-elb c${r.depth}` }) : null,
    r.down ? h('span', { class: `rc-dn c${r.depth}` }) : null,
    node(r.f, `c${r.depth}`));
  const sub = (r: RecentRow) => r.f.kind !== 'topic' ? t('rct_kind_thread') : r.kids ? tn('rct_topic', r.kids) : t('rct_topic_none');
  const when = (at: number, un: boolean) => at ? h('span', { class: `rc-w${un ? ' un' : ''}` }, ago(at)) : null;
  /** `#tag` in the filter, or out of it (a pill of a row, a filter of the bar). */
  const flip = (k: keyof typeof F, tag: string) => { F[k].q = toggleTag(F[k].q, tag); render(); };
  /** Pills of a row's tags: inside the row's link, so a tap filters instead of opening the conversation. */
  const pills = (f: PublicThread, k: keyof typeof F) => tagsOf(f).map(x => h('span', { class: `rc-tg ${tagHue(x)}`, role: 'button', tabindex: '0', 'data-tag': x, title: `#${x}`,
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); flip(k, x); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); flip(k, x); } } }, x));

  const row = (r: RecentRow, i: number, now?: NowHooks) => {
    const k = now ? 'now' : 'rc';
    const un = host.unread(r.f), name = r.f.kind === 'topic' ? topicName(r.f) : r.f.title;
    // Now: the space before the kind on a rail row (every space mixed); a thread's chips with its pills, its « I am
    // waiting for » on a line of its own.
    const extra = now && r.f.kind !== 'topic' && !r.ctx ? now.extra(r.f).filter((x): x is Node => !!x) : [];
    const chips = extra.filter(x => !(x as HTMLElement).classList?.contains('await-line')), wait = extra.filter(x => !chips.includes(x));
    return h('a', { href: '#', class: rowClass(r, { unread: un, mark: host.mark(r.f), mine: !!now?.mine(r.f), sel: host.sel() === r.f.id }),
      'data-k': `rc:${r.f.id}`, title: r.f.archived ? `${name}\n${host.say(r.f)}` : name, 'aria-current': host.sel() === r.f.id ? 'true' : undefined, ...(now ? now.press(r.f) : {}),
      onclick: (e: Event) => { e.preventDefault(); host.go(r.f); } },
      gutter(r, i === 0),
      // A topic's pills on its meta line, a thread's on a line of their own under its title (beside it they cut the
      // title too early on a phone).
      h('span', { class: 'rc-main' }, h('span', { class: 'rc-t' }, name),
        r.depth === 0 ? h('span', { class: 'rc-s' }, now ? h('b', { class: 'rc-sp' }, spaceName(r.f.space)) : null, now ? ' · ' : null, sub(r), ...chips, ...pills(r.f, k))
          : chips.length || tagsOf(r.f).length ? h('span', { class: 'rc-s rc-tgs' }, ...chips, ...pills(r.f, k)) : null,
        ...wait),
      h('span', { class: 'rc-end' }, host.label(r.f), when(r.at, un)),
      un ? h('span', { class: 'rc-dot', 'aria-hidden': 'true' }) : null,
      now && !r.ctx ? now.menu(r.f) : null);
  };

  /** `#tag` filters of the list's tags (most used first), under the segment; none without tags. `space` undefined = Now. */
  function tagBar(k: keyof typeof F, space: string | undefined) {
    const all = recentsTags(host.threads(), space), on = new Set(tagTerms(F[k].q));
    return all.length ? h('div', { class: 'rc-tags', role: 'group', 'aria-label': t('rct_tags') },
      ...all.map(x => h('button', { type: 'button', class: `rc-tf${on.has(x) ? ' on' : ''}`, 'aria-pressed': String(on.has(x)), 'data-k': `rct:${x}`,
        onclick: () => flip(k, x) }, `#${x}`))) : null;
  }
  /** The one filter bar (the Bar's Topics, Now): All / For me / Active / Unread · N, the search, the tags. */
  /** `extra`: what closes the filter row (the Topics tab's « + Topic »). */
  function filterBar(k: keyof typeof F, space: string | undefined, extra: HTMLElement | null = null) {
    const s = F[k], n = recentsUnread(host.threads(), space, host.unread);
    const seg = h('div', { class: 'seg rc-seg', role: 'group', 'aria-label': t('rct_btn') },
      ...RECENTS_FILTERS.map(x => h('button', { type: 'button', class: s.filter === x ? 'on' : '', 'aria-pressed': String(s.filter === x), 'data-k': `rcf:${x}`,
        onclick: () => { s.filter = x; saveFilter(k, x); render(); } }, t(FILTER_LABEL[x]), x === 'unread' && n ? h('span', { class: 'n' }, ` · ${n}`) : null)));
    // Clear (the cross, Esc in the field): the text only, the #tag pills follow it; the focus stays in the field. Our own
    // button, not type=search's (none in Firefox, uneven in WebKit), which style.css hides.
    const clear = () => { s.q = ''; render(); cur(q).focus(); };
    const q = h('input', { type: 'search', class: 'rc-q', 'data-draft': `${k}-q`, placeholder: t('rct_filter'), 'aria-label': t('rct_filter'), autocomplete: 'off', spellcheck: 'false',
      oninput: (e: Event) => { s.q = (e.target as HTMLInputElement).value; render(); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape' && s.q) { e.preventDefault(); e.stopPropagation(); clear(); } } }) as HTMLInputElement;
    q.value = s.q;
    const x = s.q ? h('button', { type: 'button', class: 'rc-qx', 'data-k': `${k}-qx`, title: t('rct_clear'), 'aria-label': t('rct_clear'), onclick: clear }, icon('x', 14) as unknown as Node) : null;
    return [h('div', { class: 'rc-flt' }, seg, h('span', { class: 'rc-qw' }, q, x), extra), tagBar(k, space)];
  }
  const blankKey = (s: { filter: RecentsFilter; q: string }): Key => s.q ? 'rct_none' : s.filter === 'unread' ? 'rct_none_unread' : s.filter === 'mine' ? 'rct_none_mine' : 'rct_none';

  function body(space: string) {
    const rows = recentsTree(host.threads(), space, opts(F.rc.filter, F.rc.q));
    // « + Topic » ends the filter row (alone on its own row above the filters it looked stray).
    const topic = h('button', { class: 'btn ic topic-btn', type: 'button', title: t('new_topic_title', { space: spaceName(space) }), 'aria-label': t('new_topic_title', { space: spaceName(space) }),
      onclick: () => host.newTopic(space) }, icon('messageSquarePlus', 16) as unknown as Node, h('span', {}, t('topic_btn')));
    const head = h('div', { class: 'rc-head' }, ...filterBar('rc', space, topic));
    const empty = !rows.length && !host.more(space) ? h('div', { class: 'blank', 'data-k': 'rc-blank' }, t(blankKey(F.rc))) : null;
    const shown = windowed('rc', `${space}\n${F.rc.filter}\n${F.rc.q}`, rows), cut = shown.length < rows.length;
    // The sentinel first grows the window, then pages the hub's next threads.
    const more = cut || host.more(space) ? h('div', { class: 'rc-more', 'data-k': 'rc-more', 'data-space': space, 'data-grow': cut ? 'rc' : undefined }, t('ex_loading')) : null;
    return [head, h('div', { class: 'rc-list', role: 'list' }, ...shown.map((r, i) => row(r, i)), empty, more)];
  }

  return {
    nowEl(o) {
      const all = [...host.threads()], spaces = [...new Set(all.filter(f => !f.general).map(f => f.space))].sort((a, b) => spaceName(a).localeCompare(spaceName(b)));
      // A space left (or not synced yet): every space for now, the choice kept for when it is back.
      const sp = spaces.includes(nowSpace) ? nowSpace : '';
      const pick = h('select', { class: 'now-sp', 'data-k': 'now-sp', 'aria-label': t('now_space'), onchange: (e: Event) => setNowSpace((e.target as HTMLSelectElement).value) },
        h('option', { value: '' }, t('now_space_all')), ...spaces.map(s => h('option', { value: s }, spaceName(s)))) as HTMLSelectElement;
      pick.value = sp;
      const rows = nowTree(sp ? all.filter(f => f.space === sp) : all, opts(F.now.filter, F.now.q), o.mine, o.muted);
      const shown = windowed('now', `${sp}\n${F.now.filter}\n${F.now.q}`, rows);
      // The default view (Active, nothing typed) keeps its own empty line; a filter of mine says so instead.
      const plain = F.now.filter === 'active' && !F.now.q;
      const plainNow = plain && !sp;
      const [flt, tags] = filterBar('now', sp || undefined);
      // The space menu on the line of the tags: next to the search it crushed it in the 360 px column.
      const second = spaces.length > 1 ? h('div', { class: 'now-sp-row' }, pick, tags) : tags;
      return h('div', { class: 'now-wrap' }, h('div', { class: 'rc-head now-head' }, flt, second),
        h('div', { class: 'rc-list now-tree', role: 'list' }, o.top, ...shown.map((r, i) => row(r, i, o)),
          !rows.length && (!o.top || !plainNow) ? h('div', { class: 'blank', 'data-k': 'now-blank' }, t(plainNow ? 'now_empty' : blankKey(F.now))) : null,
          shown.length < rows.length ? h('div', { class: 'rc-more', 'data-k': 'now-more', 'data-grow': 'now' }, t('ex_loading')) : null));
    },
    inline: space => body(space),
    watch() {
      obs?.disconnect(); obs = null;
      const m = document.querySelector('.rc-only .rc-more, .now-tree > .rc-more') as HTMLElement | null;
      if (!m) return;
      const grow = m.dataset.grow as keyof typeof win | undefined;
      obs = new IntersectionObserver(es => {
        if (!es.some(e => e.isIntersecting)) return;
        obs?.disconnect(); obs = null;   // once per render: the next render watches its own sentinel
        if (grow) { win[grow].n += RC_PAGE; render(); } else host.loadMore(m.dataset.space!);
      }, { root: grow === 'now' ? m.closest('.scroll') : m.closest('.rc-list'), rootMargin: '0px 0px 600px 0px' });
      obs.observe(m);
    },
    flat: (space, limit) => recentsFlat(host.threads(), space, limit),
    flatEl(items, sel, pick, hover, allSpaces, keys = true, label = t('rct_btn')) {
      const line = (x: FlatRecent, i: number) => {
        const f = x.f, un = host.unread(f), name = f.kind === 'topic' ? topicName(f) : f.title;
        const where = [t(f.kind === 'topic' ? 'rct_kind_topic' : 'rct_kind_thread'), x.root ? topicName(x.root) : '', allSpaces ? spaceName(f.space) : ''].filter(Boolean).join(' · ');
        return h('div', { class: `rc-hit${i === sel ? ' on' : ''}${un ? ' unread' : ''}`, 'data-k': `rh:${f.id}`, role: 'option', 'aria-selected': String(i === sel),
          onclick: () => pick(i), onmousemove: () => { if (i !== sel) hover(i); } },
          un ? h('span', { class: 'rc-dot' }) : h('span', { class: 'rc-dot off' }), node(f, ''),
          h('div', { class: 'pal-main' }, h('div', { class: 'pal-top' }, h('span', { class: 'pal-title' }, name)), h('div', { class: 'pal-meta' }, where)),
          h('span', { class: 'rc-end' }, host.label(f), when(f.updatedAt, un)),
          keys && i < 9 ? h('kbd', { class: 'rc-kbd' }, `${MOD}${i + 1}`) : null);
      };
      return h('div', { class: 'pal-list rc-flat', role: 'listbox', 'aria-label': label },
        h('div', { class: 'group label' }, label), ...items.map(line));
    },
  };
}
