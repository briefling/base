// Long pastes as text attachments: a paste over PASTE_LINES lines or PASTE_CHARS characters goes up as a
// `collage-YYYY-MM-DD-HHMM.txt` (text/plain) instead of filling the composer; the chip offers to put it back as text.
// In a conversation a text/plain attachment shows its first PREVIEW_LINES lines, a click shows it all.
export const PASTE_LINES = 40;
export const PASTE_CHARS = 4000;
export const PREVIEW_LINES = 6;
/** Bigger text attachments are not fetched for a preview: the plain download chip stays. */
export const PREVIEW_MAX_BYTES = 1024 * 1024;

const lineCount = (text: string) => text.split(/\r\n|\r|\n/).length;

/** True when a pasted text should become an attachment. */
export function isLongPaste(text: string): boolean {
  return text.length > PASTE_CHARS || lineCount(text) > PASTE_LINES;
}

/** File name of a paste made at `d`, local time: `collage-2026-11-21-1432.txt`. */
export function pasteName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `collage-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.txt`;
}

/** The folded preview: the first `n` lines, and whether there is more to show. */
export function previewOf(text: string, n = PREVIEW_LINES): { head: string; more: boolean } {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  return { head: lines.slice(0, n).join('\n'), more: lines.length > n };
}

/** `text` inserted in `value` in place of the selection [start, end). */
export function insertAt(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  return { value: value.slice(0, start) + text + value.slice(end), caret: start + text.length };
}
