// sidebar foot): the steps the worker and the page noted on the last taps
// (notiftrace.ts), to read on the device and paste in a conversation. Shown on every device, unconditionally: an entry
// gated on the suspected component (iPhone app detection, a tap noted by the worker) stayed hidden exactly when it broke.
import type { UiKit } from './modules.ts';
import { clearTrace, readTrace, traceText } from './notiftrace.ts';

export interface NotifTraceView {
  /** The foot's button (always). */
  button(): HTMLElement;
  /** The dialog while open, else null. */
  dialog(): HTMLElement | null;
  /** Re-reads the trace (start, back in the foreground); re-renders when the dialog is open. */
  refresh(): void;
}

export function notifTraceView(kit: Pick<UiKit, 'h' | 't' | 'render'>): NotifTraceView {
  const { h, t, render } = kit;
  let open = false, text = '', copied = false;
  const load = async () => { text = traceText(await readTrace()); };
  const show = async () => { await load(); open = true; copied = false; render(); };
  const close = () => { open = false; render(); };
  const copy = async () => { try { await navigator.clipboard.writeText(text); copied = true; render(); } catch { /* the text stays selectable */ } };
  const clear = async () => { await clearTrace(); await load(); render(); };
  return {
    button: () => h('button', { class: 'linkbtn', type: 'button', 'data-k': 'notif-trace', onclick: () => void show() }, t('ntr_btn')),
    dialog: () => !open ? null : h('div', { class: 'pal-wrap', 'data-k': 'notif-trace-dlg' },
      h('div', { class: 'scrim', onclick: close }),
      h('div', { class: 'dlg ntr-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ntr-t', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } } },
        h('h2', { id: 'ntr-t' }, t('ntr_title')),
        h('div', { class: 'sp-hint' }, t('ntr_hint')),
        h('pre', { class: 'ntr-text', 'data-k': 'ntr-text' }, text || t('ntr_empty')),
        h('div', { class: 'dlg-btns' },
          h('button', { class: 'btn ghost', type: 'button', 'data-k': 'ntr-clear', onclick: () => void clear() }, t('ntr_clear')),
          navigator.clipboard ? h('button', { class: 'btn ghost', type: 'button', 'data-k': 'ntr-copy', onclick: () => void copy() }, copied ? t('ntr_copied') : t('ntr_copy')) : null,
          h('button', { class: 'btn pri', type: 'button', 'data-k': 'ntr-close', onclick: close }, t('ntr_close'))))),
    refresh: () => void load().then(() => { if (open) render(); }),
  };
}
