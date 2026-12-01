// Tables of the Platform page (client/src/platformview.ts, client/src/pilotsview.ts): a management screen, so one row
// per item under fixed headers, a search above, and on a phone the table scrolls sideways with every column kept.
// Order stays the one the hub sends (alphabetical; no sorting by column, KISS).
import type { UiKit } from './modules.ts';

/** Accents and case folded: « Études » matches « etudes ». */
export const fold = (x: string): string => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Does a row whose searchable texts are `fields` match the query? Every word of it, in any field; empty = all. */
export function matches(q: string, fields: readonly (string | undefined)[]): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.filter((f): f is string => !!f).map(fold).join('\n');
  return words.every(w => hay.includes(w));
}

/** The search field, an optional control after it (a toggle), and « N of M » once rows are hidden. */
export function searchBar(k: UiKit, o: { key: string; value: string; set(v: string): void; shown: number; total: number; extra?: HTMLElement | null }): HTMLElement {
  const { h, t } = k;
  return h('div', { class: 'pf-bar', 'data-k': `pf-bar-${o.key}` },
    h('input', { class: 'pf-search', type: 'search', 'data-k': `pf-search-${o.key}`, value: o.value, placeholder: t('pf_search'), 'aria-label': t('pf_search'), spellcheck: 'false',
      oninput: (e: Event) => o.set((e.target as HTMLInputElement).value) }),
    o.extra ?? null,
    o.shown !== o.total ? h('span', { class: 'pf-count', 'data-k': `pf-count-${o.key}` }, t('pf_count', { n: o.shown, m: o.total })) : null);
}

/** Header row + body; `rows` are <tr> with a unique data-k each (client/src/patch.ts pairs nodes by it). */
export function table(k: UiKit, o: { key: string; cols: string[]; rows: HTMLElement[]; empty: string }): HTMLElement {
  const { h } = k;
  return h('div', { class: 'pf-tw' },
    h('table', { class: 'pf-table', 'data-k': `pf-table-${o.key}` },
      h('thead', {}, h('tr', {}, ...o.cols.map((c, i) => h('th', { scope: 'col', 'data-k': `pf-th-${o.key}-${i}` }, c)))),
      h('tbody', {}, ...(o.rows.length ? o.rows : [h('tr', { 'data-k': `pf-empty-${o.key}` }, h('td', { class: 'pf-empty', colspan: String(o.cols.length) }, o.empty))]))));
}
