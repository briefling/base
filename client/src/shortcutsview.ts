// Desktop keyboard shortcuts (rules in client/src/shortcuts.ts): the switcher of recent conversations (Ctrl+Tab or
// ⌥Tab held: a list over the page after a short hold, released = open the selection, in any space), ⌘1…9 (n-th space
// of the sidebar), the space picker (⌘P: recent spaces first, type to filter) and the help (⌘/). The list of recents lives in this browser (localStorage, per signed-in person).
// main.ts calls `seen()` on each render and shows `el()` over the shell; the listeners are set once here.
import type { PublicThread } from '../../protocol/frames.ts';
import { isGeneralId } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';
import { spaceGlyph } from './spaceiconview.ts';
import type { RecentsModule } from './recentsview.ts';
import { bumpMru, filterSpaces, isHelp, isSpacePicker, parseMru, pickerOrder, pickerStart, spaceIndex, startSwitch, stepSwitch, switchMod, type Switch } from './shortcuts.ts';

export interface ShortcutsDeps {
  /** The conversation on screen (null: a list, Now…). */
  sel(): string | null;
  goRecent(f: PublicThread): void;
  /** Same as a click on the space in the sidebar. */
  goSpace(id: string): void;
  /** Spaces in their sidebar order. */
  spaces(): string[];
  /** The space on screen (null: Now, new space). */
  space(): string | null;
  /** Counters of a space row in the sidebar: your turn, unread Lounge topics (0 when muted). */
  badges(id: string): { you: number; lounge: number };
  /** Icon its admin gave the space (client/src/spaceiconview.ts), undefined = the folder. */
  spaceIcon(id: string): string | undefined;
  rc(): RecentsModule;
  /** A dialog that owns the keyboard is open (search palette, profile, file viewer). */
  busy(): boolean;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** Hold this long before the list shows: a quick press-release just flips to the previous conversation. */
const SHOW_AFTER_MS = 150;

export function shortcutsModule(k: UiKit, d: ShortcutsDeps) {
  const { h, t, render } = k;
  const storeKey = () => `briefling.recents.${k.me()}`;
  let owner = '', mru: string[] = [];
  const list = () => {
    if (owner !== k.me()) { owner = k.me(); try { mru = parseMru(localStorage.getItem(storeKey())); } catch { mru = []; } }
    return mru;
  };
  // Spaces opened, most recent first: same rules, its own key (the picker, ⌘P).
  const spaceKey = () => `briefling.recentSpaces.${k.me()}`;
  let spOwner = '', spMru: string[] = [];
  const spList = () => {
    if (spOwner !== k.me()) { spOwner = k.me(); try { spMru = parseMru(localStorage.getItem(spaceKey())); } catch { spMru = []; } }
    return spMru;
  };
  let sw: Switch | null = null, shown = false, showTimer: number | undefined, help = false;
  /** The space picker while open: the typed filter, the selected row, the order taken at opening. */
  let pk: { q: string; i: number; order: string[] } | null = null;

  function seen(id: string | null, space: string | null = null) {
    if (space && spList()[0] !== space) {
      spMru = bumpMru(spList(), space);
      try { localStorage.setItem(spaceKey(), JSON.stringify(spMru)); } catch { /* storage full or off */ }
    }
    if (!id || id === 'new' || isGeneralId(id) || !k.thread(id) || list()[0] === id) return;
    mru = bumpMru(list(), id);
    try { localStorage.setItem(storeKey(), JSON.stringify(mru)); } catch { /* storage full or off */ }
  }
  function openPicker() {
    const order = pickerOrder(spList(), d.spaces());
    pk = { q: '', i: pickerStart(order, d.space()), order }; help = false; render();
    (document.querySelector('[data-k="spaces"] input') as HTMLInputElement | null)?.focus();
  }
  function closePicker() { pk = null; render(); }
  const pickerRows = (p: NonNullable<typeof pk>) => filterSpaces(p.order.map(id => ({ id, name: k.spaceName(id) })), p.q);
  function pickSpace(id: string | undefined) { if (!id) return; pk = null; help = false; d.goSpace(id); }
  function stop() { const was = shown; sw = null; shown = false; window.clearTimeout(showTimer); if (was) render(); }
  function commit() {
    const id = sw ? sw.ids[sw.i] : undefined;
    stop();
    const f = id ? k.thread(id) : undefined;
    if (f) d.goRecent(f);
  }
  const held = (e: KeyboardEvent | MouseEvent, s: Switch) => s.mod === 'Control' ? e.ctrlKey : e.altKey;

  // Capture: the composer and the lists have their own Tab/Escape handlers, the switcher goes first while it is held.
  window.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (sw && !held(e, sw)) commit(); // the modifier's keyup was missed (released outside the window)
    const mod = switchMod(e);
    if (sw) {
      e.preventDefault(); e.stopPropagation();
      if (mod) { sw = stepSwitch(sw, e.shiftKey); if (shown) render(); }
      else if (e.key === 'Escape') stop();
      else if (e.key === 'Enter') commit();
      return;
    }
    if (!mod || d.busy() || pk) return;
    const s = startSwitch(list(), id => !!k.thread(id), d.sel(), mod, e.shiftKey);
    e.preventDefault(); e.stopPropagation();
    if (!s) return;
    sw = s; help = false;
    showTimer = window.setTimeout(() => { if (sw) { shown = true; render(); } }, SHOW_AFTER_MS);
  }, { capture: true });
  window.addEventListener('keyup', (e) => { if (sw && e.key === sw.mod) commit(); }, { capture: true });
  // Another window or app took the keyboard (⌘Tab away): nothing is opened behind the person's back.
  window.addEventListener('blur', () => { if (sw) stop(); });
  document.addEventListener('visibilitychange', () => { if (sw && document.visibilityState !== 'visible') stop(); });

  // Bubble, after the palette's own ⌘1…9 (its rows) which marks the event handled.
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    // ⌘P: never the print dialog, even when another dialog owns the keyboard; a second ⌘P closes the picker.
    if (isSpacePicker(e, MAC)) { e.preventDefault(); if (pk) closePicker(); else if (!d.busy()) openPicker(); return; }
    if (isHelp(e, MAC)) { e.preventDefault(); help = !help; render(); return; }
    if (help && e.key === 'Escape') { help = false; render(); return; }
    const n = spaceIndex(e, MAC);
    if (n === null || d.busy() || pk) return;
    const id = d.spaces()[n];
    e.preventDefault();
    if (id) { help = false; d.goSpace(id); }
  });

  const cmd = MAC ? '⌘' : 'Ctrl ';
  function switcherEl(s: Switch) {
    const items = s.ids.map(id => ({ f: k.thread(id)! })).filter(x => x.f);
    const pick = (i: number) => { if (sw) { sw = { ...sw, i }; commit(); } };
    const hover = (i: number) => { if (sw && sw.i !== i) { sw = { ...sw, i }; render(); } };
    const modKey = s.mod === 'Control' ? (MAC ? '⌃' : 'Ctrl') : (MAC ? '⌥' : 'Alt');
    return h('div', { class: 'pal-wrap kb-wrap', 'data-k': 'switcher' },
      h('div', { class: 'scrim', onclick: stop }),
      h('div', { class: 'palette kb-switch', role: 'dialog', 'aria-label': t('sc_switch') },
        d.rc().flatEl(items, Math.min(s.i, items.length - 1), pick, hover, true, false),
        h('div', { class: 'pal-foot' }, h('span', {}, ''), h('span', { class: 'pal-keys' }, t('sc_switch_keys', { mod: modKey })))));
  }
  function pickerEl(p: NonNullable<typeof pk>) {
    const rows = pickerRows(p), i = Math.min(p.i, rows.length - 1);
    const input = h('input', { type: 'search', value: p.q, placeholder: t('spk_ph'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('spk_title'),
      oninput: (e: Event) => {
        if (!pk) return;
        const q = (e.target as HTMLInputElement).value;
        pk = { ...pk, q, i: q.trim() ? 0 : pickerStart(pk.order, d.space()) }; render();
      },
      onkeydown: (e: KeyboardEvent) => {
        if (e.isComposing || !pk) return;
        // ⌘K from the picker: the search palette takes over (its own listener opens it), one dialog at a time.
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { pk = null; return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const n = rows.length;
          if (n) { pk = { ...pk, i: (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n }; render(); document.querySelector('[data-k="spaces"] .spk-row.on')?.scrollIntoView({ block: 'nearest' }); }
        } else if (e.key === 'Enter') { e.preventDefault(); pickSpace(rows[i]?.id); }
        // Stopped here: the document's Escape would also close the recents list behind.
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
      } });
    const row = (s: { id: string; name: string }, j: number) => {
      const b = d.badges(s.id);
      return h('div', { class: `spk-row${j === i ? ' on' : ''}`, 'data-k': `spk:${s.id}`, role: 'option', 'aria-selected': String(j === i),
        onclick: () => pickSpace(s.id), onmousemove: () => { if (pk && pk.i !== j) { pk = { ...pk, i: j }; render(); } } },
        spaceGlyph(k, d.spaceIcon(s.id), 16), h('span', { class: 'spk-name' }, s.name),
        b.lounge ? h('b', { class: 'calm', title: k.tn('lounge_unread', b.lounge) }, String(b.lounge)) : null,
        b.you ? h('b', { title: t('your_turn_count', { n: b.you }) }, String(b.you)) : null);
    };
    return h('div', { class: 'pal-wrap', 'data-k': 'spaces' },
      h('div', { class: 'scrim', onclick: closePicker }),
      h('div', { class: 'palette spk', role: 'dialog', 'aria-label': t('spk_title') },
        h('div', { class: 'pal-in' }, k.icon('folder', 18) as unknown as Node, input),
        rows.length ? h('div', { class: 'pal-list spk-list', role: 'listbox' }, ...rows.map(row)) : null,
        h('div', { class: 'pal-foot' }, h('span', {}, rows.length ? '' : t('spk_none')), h('span', { class: 'pal-keys' }, t('spk_keys')))));
  }
  function helpEl() {
    const close = () => { help = false; render(); };
    const row = (keys: string[], label: string) => h('div', { class: 'kb-row' },
      h('span', { class: 'kb-keys' }, ...keys.map(x => h('kbd', {}, x))), h('span', {}, label));
    return h('div', { class: 'pal-wrap', 'data-k': 'sc-help' },
      h('div', { class: 'scrim', onclick: close }),
      h('div', { class: 'dlg kb-help', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'kb-help-t' },
        h('h2', { id: 'kb-help-t' }, t('sc_help')),
        h('div', { class: 'kb-rows' },
          row(MAC ? ['⌃ Tab', '⌥ Tab'] : ['Ctrl Tab'], t('sc_h_switch')),
          row([`${cmd}1…9`], t('sc_h_space')),
          row([`${cmd}P`], t('sc_h_spaces')),
          row([`${cmd}K`], t('sc_h_goto')),
          row([`${cmd}⇧K`], t('sc_h_msgs')),
          row([`${cmd}/`], t('sc_h_help')),
          row([t('sc_esc')], t('sc_h_esc')))));
  }
  return {
    seen,
    /** Spaces, the recent ones first (⌘P's order, ⌘K's chips), and the one ⌘P selects first among `order`. */
    order: () => pickerOrder(spList(), d.spaces()),
    start: (order: string[]) => pickerStart(order, d.space()),
    /** The space picker, as ⌘P does: the sidebar's « Spaces » header and its magnifier open it (main.ts `side()`). */
    openPicker() { if (!pk && !d.busy()) openPicker(); },
    /** The switcher (while held, after the short delay), the space picker or the help, else null. */
    el(): HTMLElement | null { return sw && shown ? switcherEl(sw) : pk ? pickerEl(pk) : help ? helpEl() : null; },
  };
}
