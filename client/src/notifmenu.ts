// The bell of the sidebar header, at the right of the logo (protocol/notiflog.ts, hub/src/notiflog.ts): a click opens
// a popover (the bottom sheet on a phone) with my 30 most recent notifications of the last 7 days, grouped by day
// (Today, Yesterday, Earlier). The same conversation ringing again for the same reason is one row, the latest, with
// « ×4 ». A row leads with its author's avatar and a small badge of why it rang (no author: the badge's icon alone),
// then title and space · why · age; unread ones bold with an orange dot. On top: « Mark all read » and the All / Unread
// filter; at the foot: this device's alerts switch. A click on a row opens its conversation (or its view) and marks it
// read. The dot counts the ones not read that came after the menu was last opened (`notif.seen`, any device). The bell
// shows « off » while this device cannot notify (client/src/push.ts bellCut), picked on mockups.
import type { UiKit } from './modules.ts';
import { notifTarget, notifUnseen, type NotifItem, type NotifKind } from '../../protocol/notiflog.ts';

type Kit = Pick<UiKit, 'h' | 't' | 'tn' | 'icon' | 'render' | 'request' | 'post' | 'ago' | 'spaceName' | 'personName'>;
/** This device's alerts, as main.ts knows them. `status` = the switch's sub-line. */
export interface AlertsState { on: boolean; cut: boolean; status: string }
export interface NotifMenuOpts {
  alerts(): AlertsState;
  /** The switch was clicked (a gesture: the permission may be asked). */
  toggle(): Promise<void>;
  /** Route to a notification's target (same shape as a tapped push). */
  open(target: ReturnType<typeof notifTarget>): void;
  narrow(): boolean;
  /** The author's avatar (photo or initial, round for a human, square for an agent). */
  avatar(by: string, agent: boolean, space: string): HTMLElement;
}

const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
/** Delay before re-reading the list after an alert: the Push Lambda writes the row a moment after the event. */
const SOON_MS = 4000;
/** Popover width (style.css .nh-pop). */
const POP_W = 380;
/** Where the bubble's arrow sits from the popover's left edge, when there is room (style.css .nh-pop::before). */
const ARROW_X = 28;
/** Popover position: a constructed sheet, never a style attribute (the CSP `style-src 'self'` drops those: in prod the
 *  popover sat at the top left; ui-render had no CSP). */
let posSheet: CSSStyleSheet | null = null;
function placePop(x: number, y: number, ax: number) {
  if (!posSheet) { posSheet = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, posSheet]; }
  posSheet.replaceSync(`.nh-pop{left:${Math.round(x)}px;top:${Math.round(y)}px;--ax:${Math.round(ax)}px}`);
}
/** Bubble under the bell: its arrow on the bell's centre, the popover kept 8 px inside the window. */
export function bubbleAt(bell: { left: number; width: number; bottom: number }, winW: number, popW = POP_W) {
  const cx = bell.left + bell.width / 2;
  const x = Math.max(8, Math.min(cx - ARROW_X, winW - popW - 8));
  return { x, y: bell.bottom + 10, ax: Math.max(14, Math.min(cx - x, popW - 14)) };
}
/** Badge of each reason: icon and colour (style.css .nh-k-<kind>). */
const KIND_ICON: Record<NotifKind, string> = { turn: 'you', approve: 'check', lost: 'wait', msg: 'messageCircle', radar: 'radar', memory: 'memory', reminder: 'reminder', invite: 'mail' };

/** One row of the menu: the latest notification of its group, the ids of all of them, read when all are. */
export interface NotifGroup { item: NotifItem; ids: string[]; unread: string[] }
/** Same conversation and same reason = one group (memory entries: one per space); the rest stays one per row.
 *  `items` newest first, groups in the order of their latest. */
export function notifGroups(items: readonly NotifItem[], isRead: (i: NotifItem) => boolean): NotifGroup[] {
  const out: NotifGroup[] = [], by = new Map<string, NotifGroup>();
  for (const i of items) {
    const key = i.thread && i.kind !== 'reminder' ? `${i.kind}|${i.thread}` : i.kind === 'memory' ? `memory|${i.space}` : `id|${i.id}`;
    let g = by.get(key);
    if (!g) { g = { item: i, ids: [], unread: [] }; by.set(key, g); out.push(g); }
    g.ids.push(i.id);
    if (!isRead(i)) g.unread.push(i.id);
  }
  return out;
}
/** Day heading of a notification at `at`, local time. */
export function notifDay(at: number, now: number): 'today' | 'yesterday' | 'earlier' {
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const start = d0.getTime();
  if (at >= start) return 'today';
  d0.setDate(d0.getDate() - 1);
  return at >= d0.getTime() ? 'yesterday' : 'earlier';
}

/** This device's alerts switch: the bell's menu and My account › Preferences (client/src/accountview.ts). */
export function alertsSwitch(kit: Pick<UiKit, 'h' | 't' | 'icon'>, a: AlertsState, toggle: () => Promise<void>): HTMLElement {
  const { h, t, icon } = kit;
  return h('button', { class: `nh-alerts${a.on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(a.on), 'data-k': 'nh-alerts',
    onclick: () => void toggle() },
    icon(a.cut ? 'bellOff' : 'bell', 16) as unknown as Node,
    h('span', { class: 'nh-al' }, h('b', {}, t('nh_alerts')), h('span', {}, a.status)),
    h('span', { class: 'nh-sw', 'aria-hidden': 'true' }));
}
export function notifMenuModule(kit: Kit, o: NotifMenuOpts) {
  const { h, t, tn, icon, render } = kit;
  let items: NotifItem[] = [], seenAt = 0, open = false, loaded = false, unreadOnly = false, placed = false;
  const read = new Set<string>(); // clicked here (a list read before the hub wrote it must not turn it bold again)
  let timer = 0, busy: Promise<void> | null = null;
  const isRead = (i: NotifItem) => i.read || read.has(i.id);
  const unseen = () => notifUnseen(items.map(i => ({ at: i.at, read: isRead(i) })), seenAt);

  /** The menu is open: everything listed is seen (the dot goes, on every device). */
  function markSeen() {
    const top = items[0]?.at ?? 0;
    if (top > seenAt) { seenAt = top; kit.post({ type: 'notif.seen', at: top }); }
  }
  function refresh(): Promise<void> {
    return busy ??= (async () => {
      const r = await kit.request({ type: 'notif.list' }, 8000);
      if (r?.type === 'notif.list') { items = r.items; seenAt = Math.max(seenAt, r.seenAt); loaded = true; if (open) markSeen(); }
      busy = null; render();
    })();
  }
  const close = () => { open = false; render(); };
  /** Marks these read, here at once and on the hub (one frame). */
  function markRead(ids: string[]) {
    const fresh = ids.filter(id => !read.has(id));
    if (!fresh.length) return;
    fresh.forEach(id => read.add(id));
    kit.post(fresh.length === 1 ? { type: 'notif.read', id: fresh[0] } : { type: 'notif.read', ids: fresh });
  }

  function reason(i: NotifItem): string {
    if (i.kind === 'msg') return t('nh_msg', { name: !i.by ? '?' : i.byAgent ? cap(i.by) : kit.personName(i.by) ?? i.by.slice(0, 6) });
    return t(`nh_${i.kind}` as 'nh_turn');
  }
  function title(i: NotifItem): string {
    if (i.kind === 'memory') return tn('nh_mem_title', i.n ?? 0);
    if (i.kind === 'invite') return t('nh_invite_title', { space: i.title });
    return i.title;
  }
  /** Author's avatar with the reason's badge, or the reason's icon alone when nobody wrote it. */
  function lead(i: NotifItem): HTMLElement {
    const badge = (size: number) => h('span', { class: `nh-k nh-k-${i.kind}` }, icon(KIND_ICON[i.kind], size) as unknown as Node);
    if (!i.by) return h('span', { class: 'nh-lead' }, badge(15));
    return h('span', { class: 'nh-lead av' }, o.avatar(i.by, !!i.byAgent, i.space), badge(10));
  }
  function row(g: NotifGroup): HTMLElement {
    const i = g.item, unread = g.unread.length > 0;
    return h('button', { class: `nh-row${unread ? '' : ' read'}`, type: 'button', role: 'menuitem', 'data-k': `nh-${i.id}`,
      onclick: () => { markRead(g.unread); open = false; o.open(notifTarget(i)); } },
      lead(i),
      h('span', { class: 'nh-tx' }, h('span', { class: 'nh-t' }, title(i)),
        h('span', { class: 'nh-s' }, `${i.kind === 'invite' ? '' : `${kit.spaceName(i.space)} · `}${reason(i)} · ${kit.ago(i.at)}`)),
      g.ids.length > 1 ? h('span', { class: 'nh-x', 'aria-label': tn('nh_times', g.ids.length) }, `×${g.ids.length}`) : null,
      unread ? h('span', { class: 'nh-u', 'aria-label': t('nh_unread') }) : null);
  }
  function body(): HTMLElement[] {
    const groups = notifGroups(items, isRead), nUnread = groups.filter(g => g.unread.length).length;
    const shown = unreadOnly ? groups.filter(g => g.unread.length) : groups;
    const list: HTMLElement[] = [];
    if (!loaded) list.push(h('div', { class: 'nh-empty' }, t('loading')));
    else if (!shown.length) list.push(h('div', { class: 'nh-empty', 'data-k': 'nh-empty' }, t(unreadOnly && items.length ? 'nh_all_read' : 'nh_empty')));
    else {
      let day = '';
      const now = Date.now();
      for (const g of shown) {
        const d = notifDay(g.item.at, now);
        if (d !== day) { day = d; list.push(h('div', { class: 'nh-day', 'data-k': `nh-day-${d}` }, t(`nh_${d}` as 'nh_today'))); }
        list.push(row(g));
      }
    }
    const seg = (set: boolean, k: string, ...kids: (string | HTMLElement | null)[]) => h('button', { class: unreadOnly === set ? 'on' : '', type: 'button',
      'data-k': k, 'aria-pressed': String(unreadOnly === set), onclick: () => { unreadOnly = set; render(); } }, ...kids);
    return [
      h('div', { class: 'nh-head' }, h('b', { class: 'nh-h' }, t('nh_title')),
        h('button', { class: 'nh-all', type: 'button', 'data-k': 'nh-read-all', disabled: !nUnread,
          onclick: () => { markRead(groups.flatMap(g => g.unread)); render(); } }, icon('check', 14) as unknown as Node, t('nh_read_all'))),
      h('div', { class: 'nh-filt' }, h('div', { class: 'seg' },
        seg(false, 'nh-f-all', t('nh_filter_all')),
        seg(true, 'nh-f-unread', t('nh_filter_unread'), nUnread ? h('b', { class: 'nh-n' }, String(nUnread)) : null))),
      h('div', { class: 'nh-list' }, ...list),
      h('div', { class: 'nh-foot' }, alertsSwitch(kit, o.alerts(), o.toggle)),
    ];
  }

  return {
    /** The bell, at the right of the logo. */
    button(): HTMLElement {
      const a = o.alerts(), n = unseen();
      const label = a.cut ? t('nh_btn_cut') : t('nh_title');
      return h('button', { class: `btn ic nh-bell${a.cut ? ' cut' : ''}${open ? ' open' : ''}`, type: 'button', 'data-k': 'nh-bell', title: label,
        'aria-label': n ? `${label} · ${tn('nh_unseen', n)}` : label, 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        onclick: (e: MouseEvent) => {
          if (open) return close();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const b = bubbleAt(r, innerWidth); placePop(b.x, b.y, b.ax); placed = true;
          open = true; markSeen(); render(); void refresh();
        } },
        icon(a.cut ? 'bellOff' : 'bell', 16) as unknown as Node,
        n ? h('b', { class: 'nh-dot', 'data-k': 'nh-dot' }, n > 9 ? '9+' : String(n)) : null);
    },
    /** The open menu (null when closed). */
    el(): HTMLElement | null {
      if (!open) return null;
      const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
      if (!o.narrow() && placed) return h('div', { class: 'nh-wrap', 'data-k': 'nh-menu', onkeydown: keys }, h('div', { class: 'nh-scrim', onclick: close }),
        h('div', { class: 'nh-pop', role: 'menu', 'aria-label': t('nh_title') }, ...body()));
      return h('div', { class: 'sheet-wrap', 'data-k': 'nh-menu', onkeydown: keys }, h('div', { class: 'scrim', onclick: close }),
        h('div', { class: 'sheet nh-sheet', role: 'menu', 'aria-label': t('nh_title') }, ...body(),
          h('button', { class: 'sheet-row cancel', type: 'button', onclick: close }, t('su_close'))));
    },
    isOpen: () => open,
    close,
    /** Connected (each connection): read the list for the dot. */
    refresh,
    /** Something may have rung (an alert here, back on screen): read again once the Push Lambda wrote it. */
    soon() { window.clearTimeout(timer); timer = window.setTimeout(() => void refresh(), SOON_MS); },
  };
}
export type NotifMenuModule = ReturnType<typeof notifMenuModule>;
