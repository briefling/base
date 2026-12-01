// Personal groups of spaces in the sidebar (protocol/spacegroups.ts, hub/src/spacegroups.ts): one level, display only,
// mine only, the same on all my devices. No permanent button: everything goes through the context menu, a right click
// on desktop, a long press on a phone (the bottom sheet): on a space « Put in a group » (my groups + « New group… »,
// which asks the name) and « Take out of the group »; on a group Rename, Icon, Dissolve (its spaces back at the top
// level). A group folds on a click on its header (fold state per device, localStorage); folded, it counts its spaces'
// Your turn and Lounge unread, muted ones left out (grayed inside it). Rules in client/src/mygroups.ts.
// Order: spaces and groups make one mixed list, in my order (stored with the groups). On desktop, a row is dragged with
// the mouse (pointer events, no HTML5 drag and drop: unreliable on iOS): dropped on a group header it goes inside, between
// two rows it goes there, a group stays at the top level. On a phone, the long press menu offers « Reorganize »: the
// list turns into rows with a ⠿ handle each, dragged with the finger, until « OK ».
import { SPACE_ICONS } from '../../protocol/spaceicon.ts';
import { GROUP_NAME_MAX, dissolveGroup, groupKey, spaceKey, groupName, groupOf, iconGroup, newGroup, outOfGroup, putInGroup, renameGroup, type SpaceGroup, type SpaceGroups } from '../../protocol/spacegroups.ts';
import type { HubFrame } from '../../protocol/frames.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';
import { barLayout, groupBadges, groupId, groupUnfolded, moveEntry, orderAfter, type Drop, type Lay } from './mygroups.ts';
import { cur, on } from './patch.ts';
import { spaceGlyph } from './spaceiconview.ts';

type Child = Node | string | null | false | undefined;
export interface GroupsKit extends Pick<UiKit, 'h' | 'icon' | 't' | 'render' | 'request' | 'send' | 'spaceName'> {
  /** Client clock for the `at` guard, strictly increasing (main.ts tick). */
  tick(): number;
  narrow(): boolean;
  muted(space: string): boolean;
  toggleMute(space: string): void;
  /** Right click (mouse) and long press (touch) on `el` open `open` (x, y = the pointer, desktop only). */
  menuOn(el: HTMLElement, open: (x?: number, y?: number) => void): void;
}

type Step = 'root' | 'pick' | 'new' | 'rename' | 'icon';
interface Menu { on: 'space' | 'group'; id: string; x?: number; up?: boolean; step: Step; name: string }
const OPEN_KEY = 'briefling.groups.open';
const DEFAULT_ICON = 'folders';

export function myGroupsModule(k: GroupsKit) {
  const { h, icon, t } = k;
  let G: SpaceGroups & Lay = { groups: [], order: [], at: -1 }; // -1: not read from the hub yet (no group drawn, menu entries off)
  let menu: Menu | null = null;
  /** « Reorganize » (phone): handles instead of the normal rows, until OK. */
  let editing = false;
  /** The order the last bar() drew from (barLayout keys): where a move starts. */
  let keys: string[] = [];
  /** A press on a row (mouse) that may become a drag; the drag itself, with where it would land. */
  let press: { key: string; x: number; y: number } | null = null;
  let drag: { key: string; drop: Drop | null; el: string; how: 'before' | 'after' | 'into' | '' } | null = null;
  let justDragged = false;
  let open = new Set<string>(((): string[] => { try { const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })());
  const keepOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...open])); } catch { /* private mode: per tab only */ } };

  const apply = (g: SpaceGroups) => { if (g.at > G.at || (G.at < 0 && g.at === 0)) G = { groups: g.groups, order: g.order ?? [], at: g.at }; };
  const store = (l: Lay) => {
    const at = k.tick();
    if (k.send({ type: 'spacegroups.set', groups: l.groups, order: l.order, at })) G = { ...l, at };
  };
  /** A menu edit of the groups: the order follows (mygroups.ts orderAfter). */
  const save = (groups: SpaceGroup[]) => { store({ groups, order: orderAfter(G, groups) }); menu = null; k.render(); };

  // ---- drag: the target under the pointer, from the rows bar() marked (data-o = the entry's key, data-in = its group).
  const side = () => document.querySelector('.side') as HTMLElement | null;
  function target(y: number): Pick<NonNullable<typeof drag>, 'drop' | 'el' | 'how'> {
    const none = { drop: null, el: '', how: '' as const };
    const d = drag!, space = d.key.startsWith('s:');
    const rows = [...document.querySelectorAll<HTMLElement>('.side [data-o]')].map(el => ({ el, r: el.getBoundingClientRect() })).filter(x => x.r.height);
    if (!rows.length) return none;
    // The row under the pointer, else the closest one (gaps between rows, above the first, below the last).
    const hit = rows.reduce((a, b) => Math.max(b.r.top - y, y - b.r.bottom, 0) < Math.max(a.r.top - y, y - a.r.bottom, 0) ? b : a);
    const key = hit.el.dataset.o!, inG = hit.el.dataset.in || null, head = hit.el.dataset.head === '1';
    const frac = (y - hit.r.top) / hit.r.height, below = frac >= .5;
    if (key === d.key || (inG && groupKey(inG) === d.key)) return none;
    const at = (into: string | null, ref: string | null, after: boolean, how: 'before' | 'after' | 'into') => ({ drop: { into, ref, after }, el: key, how });
    if (!space) { // a group: only between top-level entries; on a row inside a group, around that group
      if (inG) return { ...at(null, groupKey(inG), true, 'after'), el: groupKey(inG) };
      return at(null, key, below, below ? 'after' : 'before');
    }
    if (head) { // a group header: its top edge = before the group, the rest = inside (at the end, or first when unfolded)
      const gid = key.slice(2), first = hit.el.dataset.first;
      if (frac < .3) return at(null, key, false, 'before');
      return first ? at(gid, spaceKey(first), false, 'into') : at(gid, null, false, 'into');
    }
    return at(inG, key, below, below ? 'after' : 'before');
  }
  function startDrag(key: string) {
    drag = { key, drop: null, el: '', how: '' };
    document.documentElement.classList.add('sp-dragging');
    getSelection()?.removeAllRanges();
    k.render();
  }
  function moveDrag(y: number) {
    const s = side();
    if (s) { const r = s.getBoundingClientRect(); if (y < r.top + 36) s.scrollTop -= 12; else if (y > r.bottom - 36) s.scrollTop += 12; }
    const t = target(y);
    if (t.el !== drag!.el || t.how !== drag!.how) { Object.assign(drag!, t); k.render(); }
    else drag!.drop = t.drop;
  }
  function endDrag(drop: boolean) {
    const d = drag;
    drag = null; press = null;
    document.documentElement.classList.remove('sp-dragging');
    if (!d) return;
    justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    if (drop && d.drop) store(moveEntry(G, keys, d.key, d.drop));
    k.render();
  }
  document.addEventListener('pointermove', e => {
    if (drag) { e.preventDefault(); moveDrag(e.clientY); return; }
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) startDrag(press.key);
  }, { passive: false });
  document.addEventListener('pointerup', () => { if (drag) endDrag(true); press = null; });
  document.addEventListener('pointercancel', () => { if (drag) endDrag(false); press = null; });
  // The click a mouse drag ends with must not open the space under it.
  document.addEventListener('click', e => { if (justDragged) { e.preventDefault(); e.stopPropagation(); } }, true);
  // Touch: no scroll while a handle is dragged (the handle's touch-action is none; iOS also needs this).
  document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
  /** A row that drags: its key, the group it sits in, and where a drop on it lands (CSS shows it). */
  const mark = (el: HTMLElement | null, key: string, o: { inG?: string; head?: boolean; first?: string } = {}) => {
    if (!el) return el;
    el.dataset.o = key;
    if (o.inG) el.dataset.in = o.inG;
    if (o.head) el.dataset.head = '1';
    if (o.first) el.dataset.first = o.first;
    if (drag?.key === key) el.classList.add('dragged');
    if (drag?.el === key && drag.how) el.classList.add(`drop-${drag.how}`);
    // Mouse only: a press on the row (not on its buttons) may start a drag; touch keeps scrolling and the long press.
    if (!editing) on(el, 'pointerdown', (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || (e.target as Element).closest('button, .sub')) return;
      press = { key, x: e.clientX, y: e.clientY };
    });
    return el;
  };
  const close = () => { if (!menu) return; menu = null; k.render(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && drag) { endDrag(false); return; } if (e.key === 'Escape' && menu) close(); });
  // Desktop menu: closed by a press anywhere else (a right click elsewhere then opens that one).
  document.addEventListener('pointerdown', e => { if (menu && menu.x !== undefined && !(e.target as Element).closest?.('.grp-ctx')) close(); }, true);

  const openMenu = (on: Menu['on'], id: string, x?: number, y?: number) => {
    menu = { on, id, step: 'root', name: '' };
    if (x !== undefined && y !== undefined && !k.narrow()) {
      // CSP: no inline style; the position rides in CSS variables (style.css .grp-ctx), flipped up near the bottom.
      const r = document.documentElement.style, up = y > innerHeight - 320;
      r.setProperty('--cx', `${Math.max(8, Math.min(x, innerWidth - 248))}px`);
      r.setProperty('--cy', `${up ? Math.max(8, innerHeight - y) : y}px`);
      menu.x = x; menu.up = up;
    }
    k.render();
  };
  const focusLater = () => setTimeout(() => (document.querySelector('[data-k="grp-name"]') as HTMLInputElement | null)?.focus());
  const step = (s: Step, name = '') => { if (!menu) return; menu.step = s; menu.name = name; k.render(); if (s === 'new' || s === 'rename') focusLater(); };

  const row = (ic: Node | string, text: string, onclick: () => void, dk: string, disabled = false) =>
    h('button', { class: 'sheet-row', type: 'button', role: 'menuitem', 'data-k': dk, disabled, onclick },
      typeof ic === 'string' ? icon(ic, 20) as unknown as Node : ic, h('span', {}, text));
  const glyphOf = (g: SpaceGroup, size = 20) => icon(g.icon ?? DEFAULT_ICON, size) as unknown as Node;

  /** The name field of « New group… » and « Rename »: Enter or the button saves, Escape closes. */
  function nameForm(label: Key, done: (name: string) => void): HTMLElement {
    const m = menu!;
    const go = () => { const n = groupName(m.name); if (n) done(n); };
    const input = h('input', { class: 'grp-name', type: 'text', 'data-k': 'grp-name', value: m.name, maxlength: GROUP_NAME_MAX, placeholder: t('grp_name'), 'aria-label': t('grp_name'), autocomplete: 'off', name: 'space-group', // name: no iOS « Fill contact » bar
      oninput: (e: Event) => { m.name = (e.target as HTMLInputElement).value; const b = cur(btn) as HTMLButtonElement; b.disabled = !groupName(m.name); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } } });
    const btn = h('button', { class: 'btn primary', type: 'button', 'data-k': 'grp-ok', disabled: !groupName(m.name), onclick: go }, t(label));
    return h('form', { class: 'grp-form', onsubmit: (e: Event) => { e.preventDefault(); go(); } }, input, btn);
  }

  /** « Reorganize »: in the bottom sheet only (a phone; a mouse drags the rows). */
  const reorderRow = (m: Menu) => m.x !== undefined || G.at < 0 ? null : row('gripVertical', t('grp_reorder'), () => { menu = null; editing = true; k.render(); }, 'grp-reorder');

  function body(m: Menu): { title: string; rows: Child[] } | null {
    if (m.on === 'space') {
      const name = k.spaceName(m.id), mine = groupOf(G.groups, m.id), ready = G.at >= 0;
      if (m.step === 'pick') return { title: t('grp_put'), rows: [
        ...G.groups.filter(g => g.id !== mine?.id).map(g => row(glyphOf(g), g.name, () => save(putInGroup(G.groups, m.id, g.id)), `grp-to-${g.id}`)),
        row('folderPlus', t('grp_new'), () => step('new'), 'grp-new')] };
      if (m.step === 'new') return { title: t('grp_new'), rows: [nameForm('grp_create', n => save(newGroup(G.groups, groupId(x => crypto.getRandomValues(new Uint8Array(x))), n, m.id)))] };
      return { title: name, rows: [
        row(k.muted(m.id) ? 'bell' : 'bellOff', t(k.muted(m.id) ? 'space_unmute' : 'space_mute', { space: name }), () => { menu = null; k.toggleMute(m.id); k.render(); }, 'grp-mute'),
        row('folders', t('grp_put'), () => step(G.groups.some(g => g.id !== mine?.id) ? 'pick' : 'new'), 'grp-put', !ready),
        mine ? row('folderMinus', t('grp_out'), () => save(outOfGroup(G.groups, m.id)), 'grp-out') : null, reorderRow(m)] };
    }
    const g = G.groups.find(x => x.id === m.id);
    if (!g) return null;
    if (m.step === 'rename') return { title: t('grp_rename'), rows: [nameForm('grp_save', n => save(renameGroup(G.groups, g.id, n)))] };
    if (m.step === 'icon') return { title: t('grp_icon'), rows: [h('div', { class: 'grp-icons', role: 'group', 'aria-label': t('grp_icon') },
      ...[DEFAULT_ICON, ...SPACE_ICONS.filter(x => x !== 'folder')].map(n => {
        const on = (g.icon ?? DEFAULT_ICON) === n;
        return h('button', { class: `sp-ic-opt${on ? ' on' : ''}`, type: 'button', 'data-k': `grp-icon-${n}`, 'aria-pressed': String(on),
          title: n === DEFAULT_ICON ? t('grp_icon_default') : t(`spi_${n}` as Key), 'aria-label': n === DEFAULT_ICON ? t('grp_icon_default') : t(`spi_${n}` as Key),
          onclick: () => save(iconGroup(G.groups, g.id, n === DEFAULT_ICON ? '' : n)) }, icon(n, 18) as unknown as Node);
      }))] };
    return { title: g.name, rows: [
      row('pencil', t('grp_rename'), () => step('rename', g.name), 'grp-rename'),
      row('palette', t('grp_icon'), () => step('icon'), 'grp-icon'),
      row('folderMinus', t('grp_dissolve'), () => save(dissolveGroup(G.groups, g.id)), 'grp-dissolve'), reorderRow(m)] };
  }

  /** « Reorganize » rows: glyph, name, a ⠿ handle the finger drags (no click opens anything meanwhile), then OK. */
  function editRows<S extends { id: string; name: string }>(top: ReturnType<typeof barLayout<S>>['top'], o: { muted: ReadonlySet<string>; glyph(s: S): Node }): HTMLElement[] {
    const handle = (key: string, name: string) => h('span', { class: 'sp-handle', role: 'img', 'aria-label': t('grp_handle', { name }),
      onpointerdown: (e: PointerEvent) => { e.preventDefault(); e.stopPropagation(); startDrag(key); } }, icon('gripVertical', 18) as unknown as Node);
    const line = (key: string, glyph: Node, name: string, cls = '', o2: { inG?: string; head?: boolean; first?: string } = {}) => {
      const el = h('div', { class: `space sp-edit${cls}`, 'data-k': `ed-${key}` }, h('div', { class: 'nav' }, glyph, h('span', { class: 'nav-t' }, name), handle(key, name)));
      return mark(el, key, o2)!;
    };
    const done = h('div', { class: 'sp-edit-bar', 'data-k': 'sp-edit-bar' }, h('span', {}, t('grp_reorder_hint')),
      h('button', { class: 'btn primary', type: 'button', 'data-k': 'sp-reorder-ok', onclick: () => { editing = false; if (drag) endDrag(false); k.render(); } }, t('grp_reorder_ok')));
    return [done, ...top.flatMap(x => 'space' in x ? [line(x.key, o.glyph(x.space), x.space.name)]
      : [line(x.key, glyphOf(x.group, 16), x.group.name, ' sp-edit-g', { head: true, first: x.spaces[0]?.id }),
        h('div', { class: 'sp-grp-in', 'data-k': `ed-in-${x.group.id}` }, ...x.spaces.map(s => line(spaceKey(s.id), o.glyph(s), s.name, o.muted.has(s.id) ? ' dim' : '', { inG: x.group.id })))])];
  }

  return {
    /** Reads my groups (after each subscribe: another device may have changed them meanwhile). */
    async load() {
      const r = await k.request({ type: 'spacegroups.get' }, 8000);
      if (r?.type === 'spacegroups') { apply({ groups: r.groups, order: r.order ?? [], at: r.at }); k.render(); }
    },
    /** `spacegroups.updated` (any of my devices); true when it was one. */
    event(f: HubFrame): boolean {
      if (f.type !== 'event' || f.event !== 'spacegroups.updated') return false;
      apply(f.data); return true;
    },
    openSpace: (id: string, x?: number, y?: number) => openMenu('space', id, x, y),
    /** Sidebar: spaces and groups (headers, and their spaces when unfolded) in my order; the top-level muted spaces apart
     *  (`muted`, drawn at the bottom by main). Reorganizing: plain rows with a handle, every group unfolded. */
    bar<S extends { id: string; name: string }>(spaces: readonly S[], o: { here: string | null; muted: ReadonlySet<string>; counts(space: string): { you: number; calm: number };
      entry(s: S): (HTMLElement | null)[]; glyph(s: S): Node }): { els: (HTMLElement | null)[]; muted: S[] } {
      const lay = barLayout(G.at >= 0 ? G : { groups: [], order: [] }, spaces, o.muted);
      keys = lay.keys;
      if (editing) return { els: editRows(lay.top, o), muted: [] };
      const els = lay.top.flatMap(x => {
        if ('space' in x) { const out = o.entry(x.space); mark(out[0], x.key); return out; }
        const g = x.group, unfolded = groupUnfolded(open, x, o.here), n = unfolded ? { you: 0, calm: 0 } : groupBadges(x.spaces, o.muted, o.counts);
        const toggle = () => { if (unfolded) open.delete(g.id); else open.add(g.id); keepOpen(); k.render(); };
        const head = h('div', { class: 'nav sp-grp-h', tabindex: 0, role: 'button', 'aria-expanded': String(unfolded), 'data-k': `grp-h-${g.id}`,
          title: t(unfolded ? 'grp_fold' : 'grp_unfold', { group: g.name }), onclick: toggle, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') toggle(); } },
          icon(unfolded ? 'chevronDown' : 'chevronRight', 13) as unknown as Node, glyphOf(g, 16), h('span', { class: 'nav-t' }, g.name),
          n.calm ? h('b', { class: 'calm', 'aria-label': t('grp_unread', { n: n.calm }) }, String(n.calm)) : null,
          n.you ? h('b', { 'aria-label': t('your_turn_count', { n: n.you }) }, String(n.you)) : null);
        k.menuOn(head, (cx, cy) => openMenu('group', g.id, cx, cy));
        mark(head, x.key, { head: true, first: unfolded ? x.spaces[0]?.id : undefined });
        return [h('div', { class: 'space sp-grp', 'data-k': `grp-${g.id}` }, head,
          unfolded ? h('div', { class: 'sp-grp-in' }, ...x.spaces.flatMap(s => {
            const out = o.entry(s);
            mark(out[0], spaceKey(s.id), { inG: g.id });
            if (o.muted.has(s.id)) out[0]?.classList.add('dim');
            return out;
          })) : null)];
      });
      return { els, muted: lay.muted };
    },
    /** « Reorganize » is on (main hides the muted block and the sub-entries meanwhile). */
    editing: () => editing,
    /** Every space of the sidebar from top to bottom (⌘1…9): groups unfolded, the muted ones last. */
    flat<S extends { id: string; name: string }>(spaces: readonly S[], muted: ReadonlySet<string>): string[] {
      const lay = barLayout(G.at >= 0 ? G : { groups: [], order: [] }, spaces, muted);
      return [...lay.top.flatMap(x => 'space' in x ? [x.space.id] : x.spaces.map(s => s.id)), ...lay.muted.map(s => s.id)];
    },
    /** The open menu: a popover at the pointer on desktop, the bottom sheet on a phone (or from the keyboard). */
    el(): HTMLElement | null {
      const m = menu;
      if (!m) return null;
      const b = body(m);
      if (!b) { menu = null; return null; }
      const cancel = h('button', { class: 'sheet-row cancel', type: 'button', 'data-k': 'grp-cancel', onclick: close }, t('cancel'));
      if (m.x !== undefined) return h('div', { class: `grp-ctx${m.up ? ' up' : ''}`, role: 'menu', 'aria-label': b.title, 'data-k': 'grp-menu' },
        h('div', { class: 'sheet-t' }, b.title), ...b.rows);
      return h('div', { class: 'sheet-wrap', 'data-k': 'sheet' }, h('div', { class: 'scrim', onclick: close }),
        h('div', { class: 'sheet', role: 'menu', 'aria-label': b.title, 'data-k': 'grp-menu' }, h('div', { class: 'sheet-t' }, b.title), ...b.rows, cancel));
    },
    /** Test hook and Escape handling from main: a menu is open. */
    menuOpen: () => !!menu,
  };
}
export type MyGroupsModule = ReturnType<typeof myGroupsModule>;
