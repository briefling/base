// Settings › Export of a space (its leads; protocol/export.ts, hub/src/export.ts): the parts to put in the zip, the
// « Export » button, and the lead's latest exports with their state and a download (a fresh 15-min link per click).
// The zip is made by a background job: its end comes as `export.done`, the list follows live.
import type { HubFrame } from '../../protocol/frames.ts';
import { EXPORT_PARTS, type ExportInfo, type ExportPart } from '../../protocol/export.ts';
import type { UiKit } from './modules.ts';
import type { Key } from './i18n.ts';

const PART_KEY: Record<ExportPart, Key> = { memory: 'ex_part_memory', skills: 'ex_part_skills', threads: 'ex_part_threads', files: 'ex_part_files' };

/** The parts the boxes send: files needs the conversations (their pages link the attachments). */
export function exportToggle(cur: readonly ExportPart[], p: ExportPart, on: boolean): ExportPart[] {
  const s = new Set(cur);
  if (on) { s.add(p); if (p === 'files') s.add('threads') } else { s.delete(p); if (p === 'threads') s.delete('files') }
  return EXPORT_PARTS.filter(x => s.has(x));
}

/** What main.ts lends: the UI language (the zip's Markdown is written in it), the « ready » alert. */
export interface ExportDeps { lang(): 'fr' | 'en'; onDone(x: ExportInfo): void }

export function exportModule(k: UiKit, d: ExportDeps) {
  const { h, t, render, request, errText, since } = k;
  const size = (n: number) => n < 1024 ? t('size_b', { n }) : n < 1048576 ? t('size_kb', { n: Math.round(n / 1024) }) : t('size_mb', { n: (n / 1048576).toFixed(1) });
  const lists = new Map<string, ExportInfo[]>();
  let asked = '', parts: ExportPart[] = ['memory', 'skills', 'threads'], busy = false, msg: { err: boolean; text: string } | null = null;
  async function load(space: string) {
    const r = await request({ type: 'export.list', space }, 8000) as Extract<HubFrame, { type: 'export.list' }> | null;
    if (r) lists.set(space, r.exports);
    render();
  }
  async function start(space: string) {
    busy = true; msg = null; render();
    const r = await request({ type: 'export.start', space, parts, lang: d.lang() }, 10000, true);
    busy = false;
    if (r?.type === 'export.list') { lists.set(space, r.exports); msg = { err: false, text: t('ex_started') } }
    else msg = { err: true, text: r?.type === 'error' ? errText(r.code) : t('ex_timeout') };
    render();
  }
  async function download(space: string, x: ExportInfo) {
    const r = await request({ type: 'export.link', space, id: x.id }, 8000, true);
    if (r?.type !== 'export.link') { msg = { err: true, text: r?.type === 'error' ? errText(r.code) : t('ex_timeout') }; render(); return }
    const a = document.createElement('a');
    a.href = r.url; a.download = r.name; a.rel = 'noopener';
    document.body.append(a); a.click(); a.remove();
  }
  const stateLine = (x: ExportInfo) => x.state === 'running' ? t('ex_running')
    : x.state === 'failed' ? t('ex_failed')
    : [t('ex_ready'), x.size !== undefined ? size(x.size) : '', x.skipped ? t('ex_skipped', { n: x.skipped }) : ''].filter(Boolean).join(' · ');
  return {
    /** `export.done`: the lead's export ended (this tab or another one started it). True = handled. */
    frame(f: HubFrame): boolean {
      if (f.type !== 'export.done') return false;
      const cur = lists.get(f.space) ?? [];
      lists.set(f.space, [f.export, ...cur.filter(x => x.id !== f.export.id)].sort((a, b) => b.at - a.at));
      d.onDone(f.export);
      return true;
    },
    el(space: string): HTMLElement {
      if (asked !== space) { asked = space; msg = null; void load(space); }
      const list = lists.get(space);
      const running = list?.some(x => x.state === 'running');
      const boxes = EXPORT_PARTS.map(p => h('label', { class: 'sp-nontech', 'data-k': `ex-part-${p}` },
        h('input', { type: 'checkbox', checked: parts.includes(p), disabled: busy, onchange: (e: Event) => { parts = exportToggle(parts, p, (e.target as HTMLInputElement).checked); render(); } }),
        t(PART_KEY[p])));
      const rows = (list ?? []).map(x => h('div', { class: 'sp-row', 'data-k': `ex-row-${x.id}` },
        h('span', { class: 'sp-name' }, since(x.at), h('span', { class: 'sp-desc' }, `${x.parts.map(p => t(PART_KEY[p])).join(', ')} · ${stateLine(x)}`)),
        x.state === 'ready' ? h('button', { class: 'btn', type: 'button', 'data-k': `ex-dl-${x.id}`, onclick: () => void download(space, x) }, t('ex_download')) : null));
      return h('section', { class: 'ov-block sp-export', 'data-k': 'sp-export' },
        h('div', { class: 'group label' }, t('ex_section')),
        h('div', { class: 'sp-hint' }, t('ex_hint')),
        h('div', { class: 'sp-field' }, ...boxes),
        h('div', { class: 'sp-actions' },
          msg ? h('span', { class: msg.err ? 'err sp-err' : 'sp-notice', role: 'status', 'data-k': 'ex-msg' }, msg.text) : null,
          h('button', { class: 'btn pri', type: 'button', 'data-k': 'ex-start', disabled: busy || running || !parts.length, onclick: () => void start(space) }, t(running ? 'ex_running' : 'ex_start'))),
        list === undefined ? h('div', { class: 'sp-hint' }, t('rt_loading')) : rows.length ? h('div', { 'data-k': 'ex-list' }, ...rows) : null);
    },
  };
}
