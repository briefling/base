// ⌘K « Go to » (view in client/src/paletteview.ts): pure rules. Spaces as chips on one row (the recent ones while
// nothing is typed, the matching ones else), conversations below (recent, or filtered on their name), and once text is
// typed a last row « Search "…" in the messages » that hands over to ⌘⇧K. Local only: nothing goes to the hub.
// One selection for the whole palette: Tab / ⇧Tab move along the chips (←/→ stay with the text), ↓/↑ go
// from the chips to the conversations (and the last row) and back.
import { fold } from './shortcuts.ts';

/** Chips shown at most (⌘1…9 reach them all); the conversations listed at most. */
export const GO_CHIPS = 9;
export const GO_ROWS = 30;

export type GoZone = 'space' | 'conv' | 'msg';
/** The selection: its zone, the chip index (kept while it is on a row, ↑ comes back to it) and the row index. */
export interface GoSel { zone: GoZone; chip: number; row: number }
/** What the palette shows: chips, conversation rows, and the « search the messages » row (text typed). */
export interface GoCounts { chips: number; convs: number; msg: boolean }
export type GoKey = 'next' | 'prev' | 'up' | 'down';

/** Every word of `q` in `name`, accents and case ignored (same folding as the ⌘P filter). */
export function nameMatches(name: string, q: string): boolean {
  const hay = fold(name);
  return fold(q).split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

/** Conversations offered: the recent ones when nothing is typed, else those whose name holds every word; order kept. */
export function goConvs<T>(items: readonly T[], q: string, name: (x: T) => string, limit = GO_ROWS): T[] {
  return (q.trim() ? items.filter(x => nameMatches(name(x), q)) : [...items]).slice(0, limit);
}

/** First selection: the chip `chip` (⌘P's previous space when nothing is typed, the first match else), the first
 *  conversation without chips, the « search the messages » row without either. */
export function goStart(c: GoCounts, chip = 0): GoSel {
  if (c.chips) return { zone: 'space', chip: Math.min(Math.max(chip, 0), c.chips - 1), row: 0 };
  return { zone: c.convs || !c.msg ? 'conv' : 'msg', chip: 0, row: 0 };
}

/** A move. Tab / ⇧Tab: next or previous chip, wrapping around; from a row, back on the chip kept. Null without chips
 *  (the caller keeps the focus in the field anyway). */
export function goMove(s: GoSel, c: GoCounts, k: GoKey): GoSel | null {
  if (k === 'next' || k === 'prev') {
    if (!c.chips) return null;
    const n = c.chips, at = Math.min(s.chip, n - 1);
    return { ...s, zone: 'space', chip: s.zone !== 'space' ? at : (at + (k === 'next' ? 1 : n - 1)) % n };
  }
  if (k === 'down') {
    if (s.zone === 'space') return c.convs ? { ...s, zone: 'conv', row: 0 } : c.msg ? { ...s, zone: 'msg' } : s;
    if (s.zone === 'conv') return s.row + 1 < c.convs ? { ...s, row: s.row + 1 } : c.msg ? { ...s, zone: 'msg' } : s;
    return s;
  }
  if (s.zone === 'msg') return c.convs ? { ...s, zone: 'conv', row: c.convs - 1 } : c.chips ? { ...s, zone: 'space' } : s;
  if (s.zone === 'conv') return s.row > 0 ? { ...s, row: s.row - 1 } : c.chips ? { ...s, zone: 'space' } : s;
  return s;
}

/** The move of a keydown: Tab / ⇧Tab for the chips, ↑/↓ alone for the rows. ←/→ never: they move the caret.
 *  Ctrl+Tab and ⌥Tab belong to the switcher (client/src/shortcuts.ts). */
export function goKey(e: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): GoKey | null {
  if (e.altKey || e.metaKey || e.ctrlKey) return null;
  if (e.key === 'Tab') return e.shiftKey ? 'prev' : 'next';
  if (e.shiftKey) return null;
  return e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : null;
}

/** ⌘⇧K (Ctrl+Shift+K off a Mac): the search in the messages. */
export const isMsgSearch = (e: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) =>
  (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k';
/** ⌘K alone: « Go to ». */
export const isGoTo = (e: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) =>
  (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k';
