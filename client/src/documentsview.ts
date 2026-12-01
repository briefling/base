// Agents' documents in the client (plan « Documents des agents », protocol/documents.ts, hub/src/documents.ts): the
// card in the conversation (title, format, version) and the pane it opens, at the right of the conversation on a wide
// screen, full screen on a phone (style.css `.docp`). Markdown is drawn by the messages' engine (renderMarkdown); HTML
// runs in a sandboxed frame on the preview origin (isolation and contract: client/preview/docframe.ts), its text posted
// to the frame once it says it is ready; no preview origin configured = no preview, Copy and Download only. Read only (no human edit in v1): a version picker,
// Copy, Download. Texts come from the hub per version (`doc.get`, signed member read) and are cached for the tab.
// Plugged in by main.ts through client/src/modules.ts (`ConvPaneModule`); rules in client/src/documents.ts.
import type { Message, PublicThread } from '../../protocol/frames.ts';
import type { DocCard, DocInfo } from '../../protocol/documents.ts';
import type { ConvPaneModule, UiKit } from './modules.ts';
import { docFileName, docKey, docMime, shownVersion } from './documents.ts';
import { previewBase } from './preview.ts';
import { DOC_PATH, DOC_SANDBOX, isDocReady, type DocText } from '../preview/docframe.ts';

export interface DocumentsDeps {
  /** Markdown of a space drawn like a message. */
  md(text: string, space: string): DocumentFragment;
  fmtSize(n: number): string;
  iconBtn(name: string, text: string, onclick: (e: Event) => void, extra?: Record<string, any>): HTMLElement;
  /** Config `previewUrl` (origin of the HTML documents' frame), absent = no HTML preview. */
  previewUrl: string | undefined;
}

type Open = { space: string; thread: string; doc: string; card: DocCard; picked: number | null };
type Got = { info: DocInfo; text: string } | { err: string };

export function documentsModule(k: UiKit, d: DocumentsDeps): ConvPaneModule {
  const { h, t, icon, render } = k;
  let open: Open | null = null;
  const texts = new Map<string, Got>();
  const asked = new Set<string>();
  /** Last version list seen per document (the picker keeps it while another version loads). */
  const infos = new Map<string, DocInfo>();
  let copied = '';
  let copiedTimer: number | undefined;

  async function load(o: Open, n: number) {
    const key = docKey(o.doc, n);
    if (asked.has(key)) return;
    asked.add(key);
    const r = await k.request({ type: 'doc.get', space: o.space, thread: o.thread, doc: o.doc, version: n }, 10_000, true);
    if (r?.type === 'doc.text') { texts.set(key, { info: r.doc, text: r.text }); infos.set(o.doc, r.doc); }
    else texts.set(key, { err: r?.type === 'error' ? k.errText(r.code) : t('doc_err') }); // shown, not retried on each render
    render();
  }
  function show(m: Message, th: PublicThread) {
    open = { space: th.space, thread: th.id, doc: m.doc!.id, card: m.doc!, picked: null };
    // A version that failed (offline, timeout) is asked again on the next opening.
    for (const [key, g] of texts) if ('err' in g) { texts.delete(key); asked.delete(key); }
    render();
  }
  /** `refocus`: closed from the keyboard (Esc), the focus goes back to the card's button. */
  function close(refocus = false) {
    if (!open) return;
    const doc = open.doc; open = null; render();
    if (refocus) (document.querySelector(`.conv [data-doc="${CSS.escape(doc)}"] .docc-open`) as HTMLElement | null)?.focus({ preventScroll: true });
  }
  const PV_BASE = previewBase(d.previewUrl);
  // The frame (opaque origin, so `e.origin` is 'null') says it is ready: answer it with the text of the version it shows
  // (its `data-key`), and only if it is one of ours. A new version = a new `src`, so a new load and a new ready.
  window.addEventListener('message', e => {
    if (!open || e.origin !== 'null' || !isDocReady(e.data)) return;
    const f = Array.from(document.querySelectorAll<HTMLIFrameElement>('.docp-frame')).find(x => x.contentWindow === e.source);
    const got = f?.dataset.key ? texts.get(f.dataset.key) : undefined;
    if (f?.contentWindow && got && 'text' in got) f.contentWindow.postMessage({ bd: 1, type: 'doc.text', html: got.text } satisfies DocText, '*');
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && open && !e.defaultPrevented) { e.preventDefault(); close(true); } });

  const fmtLabel = (c: { format: DocCard['format'] }) => t(c.format === 'md' ? 'doc_md' : 'doc_html');

  function card(m: Message, th: PublicThread) {
    const c = m.doc!;
    // The card is redrawn with each new version (same message): the open pane follows it.
    if (open?.doc === c.id && open.thread === th.id) open.card = c;
    const on = open?.doc === c.id && open.thread === th.id;
    // A tap anywhere on the card opens it (the button is its keyboard and screen-reader way in; its click bubbles here).
    return h('div', { class: `propose k-doc docc${on ? ' on' : ''}`, 'data-t': 'doc-card', 'data-doc': c.id, onclick: () => on ? close() : show(m, th) },
      k.cardBand('file', c.title, t('card_by', { agent: k.personName(m.author.id) ?? m.author.id })),
      h('div', { class: 'k-body docc-body' },
        h('span', { class: 'docc-meta' }, `${fmtLabel(c)} · ${t('doc_v', { n: c.version })} · ${d.fmtSize(c.size)}`),
        h('button', { class: 'btn pri docc-open', type: 'button', 'data-t': 'doc-open', 'aria-pressed': String(on) },
          ...k.go(t(on ? 'doc_shown' : 'doc_open')))));
  }

  function download(n: number, text: string, format: DocCard['format'], title: string) {
    const href = URL.createObjectURL(new Blob([text], { type: docMime(format) }));
    const a = document.createElement('a'); a.href = href; a.download = docFileName(title, format, n); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }

  function pane(thread: string) {
    const o = open;
    if (!o || o.thread !== thread) return null;
    const latest = o.card.version, n = shownVersion(o.picked, latest), key = docKey(o.doc, n), got = texts.get(key);
    if (!got) void load(o, n);
    const info = got && 'info' in got ? got.info : infos.get(o.doc);
    const v = info?.versions.find(x => x.n === n);
    const title = v?.title ?? o.card.title, format = v?.format ?? o.card.format;
    const versions = Array.from({ length: latest }, (_, i) => latest - i);
    const text = got && 'text' in got ? got.text : null;
    const copy = () => {
      if (text === null || !navigator.clipboard) return;
      void navigator.clipboard.writeText(text).then(() => {
        copied = key; render(); window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => { copied = ''; render(); }, 1500);
      });
    };
    const when = v ? k.since(v.at) : '';
    const body = !got ? h('p', { class: 'det-muted', 'data-t': 'doc-loading' }, t('ex_loading'))
      : 'err' in got ? h('div', { class: 'err', role: 'status', 'data-t': 'doc-err' }, got.err)
      : format === 'html' && !PV_BASE ? h('div', { class: 'docp-soon', 'data-t': 'doc-html-off' }, icon('file', 28) as unknown as Node, h('p', {}, t('doc_html_off')))
      : format === 'html' ? h('iframe', { class: 'docp-frame', 'data-t': 'doc-frame', 'data-key': key, sandbox: DOC_SANDBOX, referrerpolicy: 'no-referrer', title,
        src: `${PV_BASE}${DOC_PATH}?k=${encodeURIComponent(key)}` })
      : h('div', { class: 'md docp-md', 'data-t': 'doc-md' }, d.md(got.text, o.space));
    return h('aside', { class: 'docp', 'aria-label': title, 'data-t': 'doc-pane', 'data-doc': o.doc },
      // One header: the version is a small chip in the grey line (plain text while there is only one),
      // Copy and Download are icons beside Close; their names stay for screen readers and as tooltips.
      h('div', { class: 'docp-head' },
        h('div', { class: 'docp-tit' }, h('div', { class: 'docp-t' }, title),
          h('div', { class: 'docp-s' }, [fmtLabel({ format }), v ? `${k.personName(v.by) ?? v.by} · ${when}` : ''].filter(Boolean).join(' · '),
            versions.length > 1
              // The chip shows « v2 ▾ »; the real select lies on it, transparent, at the touch fields' 16 px (no iOS zoom).
              ? h('label', { class: 'docp-ver' }, h('span', { class: 'vh' }, t('doc_version')), h('span', { class: 'docp-vt', 'aria-hidden': 'true' }, t('doc_vs', { n })),
                h('select', { 'data-t': 'doc-ver', onchange: (e: Event) => { o.picked = Number((e.target as HTMLSelectElement).value); render(); } },
                  ...versions.map(x => h('option', { value: String(x), selected: x === n }, x === latest ? t('doc_vs_latest', { n: x }) : t('doc_vs', { n: x })))))
              : h('span', { class: 'docp-v1', 'data-t': 'doc-v' }, ` · ${t('doc_vs', { n })}`))),
        h('button', { class: 'btn ic', type: 'button', 'data-t': 'doc-copy', title: t('doc_copy'), disabled: text === null || !navigator.clipboard, onclick: copy },
          icon(copied === key ? 'check' : 'copy', 16) as unknown as Node, h('span', { class: 'vh' }, t(copied === key ? 'doc_copied' : 'doc_copy'))),
        h('button', { class: 'btn ic', type: 'button', 'data-t': 'doc-dl', title: t('doc_download'), disabled: text === null, onclick: () => { if (text !== null) download(n, text, format, title); } },
          icon('download', 16) as unknown as Node, h('span', { class: 'vh' }, t('doc_download'))),
        d.iconBtn('x', t('doc_close'), () => close(), { class: 'btn ic docp-x', 'data-t': 'doc-close' })),
      h('div', { class: `docp-body${format === 'html' && PV_BASE && got && 'text' in got ? ' docp-hbody' : ''}` }, body));
  }

  return {
    card: { type: 'document', el: (m, th) => m.doc ? card(m, th) : null },
    pane,
    isOpen: thread => !!open && (thread === undefined || open.thread === thread),
    close: () => { if (open) { open = null; render(); } },
  };
}
