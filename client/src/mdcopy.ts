// Text the copy button of a code block or a quote puts on the clipboard (markdown.ts). Pure, no DOM: tested alone.
// Code block: its content as written, without the highlighting spans. Quote: its source lines, one `>` level removed
// (a nested quote keeps its own `>`), so a pasted quote reads as the text the author quoted.

/** The bits of a markdown-it token this module reads. */
export interface CopyToken { type: string; content: string; map: [number, number] | null }

/** Clipboard text of a `fence`/`code_block` token, or of a `blockquote_open` token given the source lines. */
export function copyText(t: CopyToken, lines: string[]): string {
  if (t.type === 'fence' || t.type === 'code_block') return t.content.replace(/\n$/, '');
  if (t.type !== 'blockquote_open' || !t.map) return '';
  return lines.slice(t.map[0], t.map[1]).map(l => l.replace(/^\s*> ?/, '')).join('\n').replace(/\s+$/, '');
}
