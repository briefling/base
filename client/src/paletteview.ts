// ⌘K « Go to » and ⌘⇧K search in the messages, one dialog in two modes. Go to (rules in client/src/goto.ts): local
// and instant, nothing goes to the hub; spaces as chips (Tab / ⇧Tab), conversations below (↑/↓), and once text is
// typed a last row that hands the text over to the search. The search: the query, the hub's answer, the scope
// (space, period). Its own file since the modules refactor: main.ts keeps its state `P` (the search frames fill it) and
// shows `paletteEl()` while `P.open`. Built once at load, at the place the block had in main.ts, so its keydown
// listener keeps its order.
import type { Message, PublicThread, SearchHit } from '../../protocol/frames.ts';
import { searchTerms, searchable, SEARCH_MAX_Q, SEARCH_PERIODS, searchSince, type SearchPeriod } from '../../protocol/search.ts';
import type { Key } from './i18n.ts';
import type { RecentsModule } from './recentsview.ts';
import type { View } from './route.ts';
import { viewOf, pieces, moveSel } from './search.ts';
import type { UiKit } from './modules.ts';
import { filterSpaces } from './shortcuts.ts';
import { goConvs, goKey, goMove, goStart, isGoTo, isMsgSearch, GO_CHIPS, type GoSel } from './goto.ts';
import { spaceGlyph } from './spaceiconview.ts';
import { topicName } from './lounge.ts';

/** The palette's state, kept in main.ts (the search frames fill it). */
export interface PaletteState {
  open: boolean; q: string; hits: SearchHit[]; threads: Map<string, PublicThread>; more: boolean; wait: boolean; sel: number;
  all: boolean; period: SearchPeriod; asked: { scope: string; space: string | undefined; since: number | undefined };
  /** 'go' = ⌘K (local), 'msg' = ⌘⇧K (the hub's search). */
  mode: 'go' | 'msg';
  /** Go to: its own text, its selection, and the spaces and conversations taken when the text last changed (a row
   *  that arrives later never moves the selection: it shows at the next key). */
  gq: string; go: GoSel; goSp: string[]; goIds: string[];
}
/** The part of main.ts' app state the palette reads or writes. */
export interface PaletteShared {
  view: View; sel: string | null; err: string; drawer: boolean; menu: unknown;
  threads: Map<string, PublicThread>; msgs: Map<string, Map<string, Message>>; loaded: Set<string>;
  jump: { thread: string; msg: string; asked?: string } | null;
}
export interface PaletteDeps {
  rc(): RecentsModule;
  goRecent(f: PublicThread): void;
  upsertThread(f: PublicThread): void;
  loadHistory(thread: string): void;
  walkBack(thread: string, oldest: string | undefined): void;
  who(m: Message): string;
  profileOn(): boolean;
  closeProfile(): void;
  viewerOn(): boolean;
  /** Spaces, the recent ones first (⌘P's order), and the one ⌘P selects first (the previous space). */
  spaceOrder(): string[];
  spaceStart(order: string[]): number;
  goSpace(id: string): void;
  spaceIcon(id: string): string | undefined;
}

export function paletteModule(k: UiKit, S: PaletteShared, P: PaletteState, d: PaletteDeps) {
  const { h, icon, t, render, spaceName, send, since } = k;
  const { rc, goRecent, upsertThread, loadHistory, walkBack, who, profileOn, closeProfile, viewerOn } = d;
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent), cmd = MAC ? '⌘' : 'Ctrl ';
  const focusInput = (select = false) => { const i = document.querySelector('.palette input') as HTMLInputElement | null; i?.focus(); if (select) i?.select(); };
  // ---------------------------------------------------------------- Go to (⌘K)
  const convName = (f: PublicThread) => f.kind === 'topic' ? topicName(f) : f.title;
  /** Takes the chips and the rows for the text typed, and puts the selection on its start. */
  function goTake() {
    const order = d.spaceOrder(), q = P.gq.trim();
    P.goSp = (q ? filterSpaces(order.map(id => ({ id, name: k.spaceName(id) })), q).map(x => x.id) : order).slice(0, GO_CHIPS);
    P.goIds = goConvs(rc().flat(undefined, q ? Infinity : undefined), q, x => convName(x.f)).map(x => x.f.id);
    P.go = goStart({ chips: P.goSp.length, convs: P.goIds.length, msg: !!q }, q ? 0 : d.spaceStart(P.goSp));
  }
  /** The rows of the snapshot, as they are now (gone ones dropped). */
  const goRows = () => { const by = new Map(rc().flat(undefined, Infinity).map(x => [x.f.id, x])); return P.goIds.map(id => by.get(id)).filter(x => !!x); };
  function openGo() {
    P.open = true; P.mode = 'go'; P.gq = ''; S.drawer = false; S.menu = null; window.clearTimeout(searchTimer);
    goTake(); render(); focusInput(true);
  }
  /** To the search in the messages, with the text typed here (or the last search when nothing is). */
  function toMsg() {
    const q = P.gq.trim() ? P.gq : P.q;
    P.mode = 'msg'; P.all = false; P.period = '30d';
    if (q !== P.q || (searchable(searchTerms(q)) && searchScope() !== P.asked.scope)) onQuery(q, 0); else render();
    focusInput(true);
  }
  function goOpen(sel: GoSel) {
    if (sel.zone === 'msg') { toMsg(); return; }
    if (sel.zone === 'space') { const id = P.goSp[sel.chip]; if (!id) return; P.open = false; d.goSpace(id); return; }
    const x = goRows()[sel.row]; if (!x) return;
    P.open = false; goRecent(x.f);
  }
  function goEl() {
    const q = P.gq.trim(), chips = P.goSp, rows = goRows(), s = P.go;
    const counts = { chips: chips.length, convs: rows.length, msg: !!q };
    const set = (n: GoSel) => { if (n.zone !== P.go.zone || n.chip !== P.go.chip || n.row !== P.go.row) { P.go = n; render(); } };
    const input = h('input', { type: 'search', value: P.gq, placeholder: t('go_ph'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('go_title'),
      oninput: (e: Event) => { P.gq = (e.target as HTMLInputElement).value; goTake(); render(); },
      onkeydown: (e: KeyboardEvent) => {
        if (e.isComposing) return;
        const m = goKey(e);
        if (m) {
          // Tab never leaves the field (focus would land on a chip and the typing would stop).
          if (m === 'next' || m === 'prev' || m === 'up' || m === 'down') e.preventDefault();
          const n = goMove(s, counts, m);
          if (n) { set(n); document.querySelector('.palette .go-chip.on, .palette .rc-hit.on, .palette .go-msg.on')?.scrollIntoView({ block: 'nearest' }); }
        } else if (e.key === 'Enter') { e.preventDefault(); goOpen(s); }
        else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); const i = Number(e.key) - 1; if (chips[i]) goOpen({ ...s, zone: 'space', chip: i }); }
        else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
      } });
    const chip = (id: string, i: number) => {
      const on = s.zone === 'space' && s.chip === i;
      return h('div', { class: `go-chip${on ? ' on' : ''}`, 'data-k': `go:${id}`, role: 'option', 'aria-selected': String(on),
        onclick: () => goOpen({ ...s, zone: 'space', chip: i }), onmousemove: () => set({ ...s, zone: 'space', chip: i }) },
        spaceGlyph(k, d.spaceIcon(id), 15), h('span', { class: 'go-name' }, k.spaceName(id)), h('kbd', { class: 'rc-kbd' }, `${cmd}${i + 1}`));
    };
    const msgOn = s.zone === 'msg';
    return h('div', { class: 'pal-wrap', 'data-k': 'palette' },
      h('div', { class: 'scrim', onclick: closePalette }),
      h('div', { class: 'palette go', role: 'dialog', 'aria-label': t('go_title') },
        h('div', { class: 'pal-in' }, icon('search', 18) as unknown as Node, input),
        chips.length ? h('div', { class: 'go-sp' }, h('div', { class: 'group label' }, t(q ? 'spaces' : 'go_spaces_recent')),
          h('div', { class: 'go-chips', role: 'listbox', 'aria-label': t('spaces') }, ...chips.map(chip))) : null,
        rows.length ? rc().flatEl(rows, s.zone === 'conv' ? s.row : -1, i => goOpen({ ...s, zone: 'conv', row: i }), i => set({ ...s, zone: 'conv', row: i }), true, false,
          t(q ? 'go_convs' : 'go_convs_recent')) : null,
        q ? h('div', { class: `go-msg${msgOn ? ' on' : ''}`, 'data-k': 'go-msg', role: 'option', 'aria-selected': String(msgOn),
          onclick: () => toMsg(), onmousemove: () => set({ ...s, zone: 'msg' }) },
          icon('search', 16) as unknown as Node, h('span', {}, t('go_msg', { q })), h('kbd', { class: 'rc-kbd' }, `${cmd}⇧K`)) : null,
        h('div', { class: 'pal-foot' }, h('span', {}, !chips.length && !rows.length && !q ? t('rct_none') : ''), h('span', { class: 'pal-keys' }, t('go_keys')))));
  }
  // ---------------------------------------------------------------- search palette (⌘K)
  let searchTimer: number | undefined;
  /** Space the palette searches by default: the open one; none from Now (every space, like before). */
  const paletteSpace = () => !('id' in S.view) ? undefined : S.view.id;
  /** Space actually searched: none when « All spaces » is on or no space is open. */
  const searchSpace = () => P.all ? undefined : paletteSpace();
  const searchScope = () => `${searchSpace() ?? ''}|${P.period}`;
  function openPalette() {
    P.open = true; P.mode = 'msg'; P.all = false; P.period = '30d'; S.drawer = false; S.menu = null;
    // Last query kept; asked again only if the reset scope (or the open space) differs from its results'.
    if (searchable(searchTerms(P.q)) && searchScope() !== P.asked.scope) onQuery(P.q); else render();
    (document.querySelector('.palette input') as HTMLInputElement | null)?.select();
  }
  function closePalette() { P.open = false; window.clearTimeout(searchTimer); render(); }
  function onQuery(q: string, delay = 400) {
    P.q = q; window.clearTimeout(searchTimer);
    if (!searchable(searchTerms(q))) { P.hits = []; P.threads.clear(); P.more = false; P.wait = false; P.sel = -1; render(); return; }
    P.wait = true; render();
    // One hub search (a Scan of the table) per pause in typing, not per key; a scope change asks at once.
    searchTimer = window.setTimeout(() => {
      const space = searchSpace(), since = searchSince(P.period, Date.now());
      P.asked = { scope: searchScope(), space, since };
      if (!send({ type: 'search', q, ...(space ? { space } : {}), ...(since !== undefined ? { since } : {}) })) P.wait = false;
    }, delay);
  }
  const SEARCH_PERIOD_LABEL: Record<SearchPeriod, Key> = { '7d': 'metrics_7d', '30d': 'metrics_30d', '1y': 'search_1y', all: 'metrics_all' };
  /** Opens the result where its thread lives, loads the history back to the message, scrolls to it and flashes it. */
  function pick(x: SearchHit | undefined) {
    const f = x && P.threads.get(x.thread);
    if (!x || !f) return;
    upsertThread(f); // opened right below: render() marks it read
    P.open = false;
    S.view = { kind: viewOf(S.threads.get(f.id) ?? f), id: f.space }; S.sel = f.id; S.err = ''; S.drawer = false;
    S.jump = x.msg ? { thread: f.id, msg: x.msg } : null;
    if (!S.loaded.has(f.id)) loadHistory(f.id);
    else if (S.jump) walkBack(f.id, [...(S.msgs.get(f.id)?.keys() ?? [])].sort()[0]); // ids are time-sortable
    render();
  }
  function paletteEl() {
    if (P.mode === 'go') return goEl();
    const terms = searchTerms(P.q);
    const input = h('input', { type: 'search', value: P.q, placeholder: t('search_ph'), maxlength: SEARCH_MAX_Q, autocomplete: 'off', spellcheck: 'false', 'aria-label': t('search'),
      oninput: (e: Event) => { onQuery((e.target as HTMLInputElement).value); },
      onkeydown: (e: KeyboardEvent) => {
        if (e.isComposing) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); P.sel = moveSel(P.sel, P.hits.length, e.key === 'ArrowDown' ? 1 : -1); render(); document.querySelector('.pal-hit.on')?.scrollIntoView({ block: 'nearest' }); }
        else if (e.key === 'Enter') { e.preventDefault(); pick(P.hits[P.sel]); }
        else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
      } });
    const marked = (text: string) => pieces(text, terms).map(p => p.hit ? h('mark', {}, p.text) : document.createTextNode(p.text));
    const row = (x: SearchHit, i: number) => {
      const f = P.threads.get(x.thread);
      if (!f) return null;
      const where = h('span', { class: 'pal-where' }, spaceName(f.space), f.kind === 'topic' ? ` · ${t('lounge')}` : '');
      const meta = x.field === 'title' ? t('search_in_title') : `${who({ author: x.author } as Message)} · ${since(x.at)}${x.field === 'file' ? ` · ${t('search_in_file')}` : ''}`;
      return h('div', { class: `pal-hit ${i === P.sel ? 'on' : ''}`, 'data-k': `h:${x.thread}:${x.msg ?? ''}`, role: 'option', 'aria-selected': String(i === P.sel),
        onclick: () => pick(x), onmousemove: () => { if (P.sel !== i) { P.sel = i; render(); } } },
        icon(f.kind === 'topic' ? 'coffee' : 'thread', 16) as unknown as Node,
        h('div', { class: 'pal-main' },
          h('div', { class: 'pal-top' }, h('span', { class: 'pal-title' }, ...(x.field === 'title' ? marked(f.title) : [f.title])), where,
            f.archived ? h('span', { class: 'chip c-calm' }, t('archived_b')) : null),
          x.field !== 'title' ? h('div', { class: 'pal-snip' }, ...marked(x.snippet)) : null,
          h('div', { class: 'pal-meta' }, meta)));
    };
    const status = !searchable(terms) ? t('search_short') : P.wait ? t('search_wait') : !P.hits.length ? t('search_none') : P.more ? t('search_more') : '';
    // Scope row: « All spaces » only when a space is open (from Now the search already covers every space), then the period.
    const rescope = (fn: () => void) => () => { fn(); onQuery(P.q, 0); (document.querySelector('.palette input') as HTMLInputElement | null)?.focus(); };
    const seg = (on: boolean, text: string, onclick: () => void, cls = '') =>
      h('button', { class: `${cls} ${on ? 'on' : ''}`.trim(), type: 'button', 'aria-pressed': String(on), onclick }, text);
    const scope = h('div', { class: 'pal-scope' },
      paletteSpace() ? h('div', { class: 'seg' }, seg(P.all, t('search_all'), rescope(() => { P.all = !P.all; }), 'pal-all')) : null,
      h('div', { class: 'seg pal-period', role: 'group', 'aria-label': t('metrics_period') },
        ...SEARCH_PERIODS.map(p => seg(P.period === p, t(SEARCH_PERIOD_LABEL[p]), rescope(() => { P.period = p; }), `p-${p}`))));
    return h('div', { class: 'pal-wrap', 'data-k': 'palette' },
      h('div', { class: 'scrim', onclick: closePalette }),
      h('div', { class: 'palette', role: 'dialog', 'aria-label': t('search') },
        h('div', { class: 'pal-in' }, icon('search', 18) as unknown as Node, h('span', { class: 'pal-mode' }, t('go_messages')), input),
        scope,
        P.hits.length && searchable(terms) ? h('div', { class: 'pal-list', role: 'listbox' }, ...P.hits.map(row)) : null,
        h('div', { class: 'pal-foot' }, h('span', {}, status), h('span', { class: 'pal-keys' }, t('search_keys')))));
  }
  document.addEventListener('keydown', (e) => {
    // ⌘K: Go to; ⌘⇧K: the messages (from Go to, with its text). The same keys again close.
    if (isGoTo(e)) { e.preventDefault(); if (P.open && P.mode === 'go') closePalette(); else openGo(); }
    else if (isMsgSearch(e)) { e.preventDefault(); if (P.open && P.mode === 'msg') closePalette(); else if (P.open) toMsg(); else { P.gq = ''; openPalette(); } }
    else if (e.key === 'Escape' && P.open) closePalette();
    else if (e.key === 'Escape' && profileOn()) closeProfile();
  });
  return { openPalette: openGo, openSearch: openPalette, paletteEl };
}
