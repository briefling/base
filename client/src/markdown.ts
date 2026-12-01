// Markdown rendering of messages: markdown-it parses (raw HTML disabled), and we build the DOM ourselves
// from the tokens, only with createElement + textContent. Never innerHTML: no XSS possible,
// hence no sanitizer needed. Links: http(s) only, new tab, no referrer (a link to this app: in place, link.ts).
import MarkdownIt from 'markdown-it';
import { t as tr } from './i18n.ts';
import { highlight } from './highlight.ts';
import { internalRoute, here } from './link.ts';
import { copyText } from './mdcopy.ts';
import { on } from './patch.ts';

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true });

type Token = ReturnType<typeof md.parse>[number];
/** Rendering of plain text (mentions, bare URLs): provided by the caller. */
export type TextRenderer = (text: string) => Node[];

const BLOCK: Record<string, string> = {
  paragraph_open: 'p', bullet_list_open: 'ul', ordered_list_open: 'ol', list_item_open: 'li',
  blockquote_open: 'blockquote', table_open: 'table', thead_open: 'thead', tbody_open: 'tbody', tr_open: 'tr', th_open: 'th', td_open: 'td',
};
const INLINE: Record<string, string> = { strong_open: 'strong', em_open: 'em', s_open: 's' };

function safeHref(href: unknown): string | null {
  try { const u = new URL(String(href ?? '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; }
}

type Parent = Element | DocumentFragment;
function inline(tokens: Token[], parent: Parent, text: TextRenderer) {
  const stack: Parent[] = [parent];
  const top = () => stack[stack.length - 1];
  for (const t of tokens) {
    if (t.type === 'text') top().append(...text(t.content));
    else if (t.type === 'code_inline') { const c = document.createElement('code'); c.textContent = t.content; top().appendChild(c); }
    else if (t.type === 'softbreak' || t.type === 'hardbreak') top().appendChild(document.createElement('br'));
    else if (INLINE[t.type]) { const el = document.createElement(INLINE[t.type]); top().appendChild(el); stack.push(el); }
    else if (t.type.endsWith('_close') && stack.length > 1) stack.pop();
    else if (t.type === 'link_open') {
      const href = safeHref(t.attrGet('href'));
      const el = href ? document.createElement('a') : document.createElement('span');
      if (href) {
        el.setAttribute('href', href);
        // A link to this app opens in place (hash router, see main.ts), any other in a new tab.
        if (!internalRoute(href, here())) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
      }
      top().appendChild(el); stack.push(el);
    } else if (t.type === 'image') {
      // Never loaded (tracking pixel): shown as a link to the image.
      const href = safeHref(t.attrGet('src'));
      const label = (t.children ?? []).map(c => c.content).join('') || tr('image');
      if (href) { const el = document.createElement('a'); el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); el.textContent = `🖼 ${label}`; top().appendChild(el); }
      else top().append(document.createTextNode(label));
    } else if (t.content) top().append(...text(t.content)); // unknown token: plain text
  }
}

const COPY_ICON = ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'];
function copyIcon(): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, String(v));
  for (const d of COPY_ICON) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
/** Copy button of a code block or a quote (top right, see `.md-copy` in style.css). None without the clipboard API
 *  (plain http, old browsers): the text stays selectable. The handler goes through on() so it survives patch(). */
function copyBtn(text: string): HTMLButtonElement | null {
  if (!navigator.clipboard || !text) return null;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'md-copy'; b.title = tr('md_copy'); b.setAttribute('aria-label', tr('md_copy'));
  b.append(copyIcon());
  let timer: number | undefined;
  on(b, 'click', (e: Event) => {
    e.stopPropagation();
    const live = e.currentTarget as HTMLButtonElement;
    navigator.clipboard.writeText(text).then(() => {
      live.classList.add('done'); live.textContent = tr('md_copied');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { live.classList.remove('done'); live.replaceChildren(copyIcon()); }, 1500);
    }, () => {});
  });
  return b;
}

/** `fold`: code blocks go inside a closed <details> with that summary (technical details of a non-technical reader). */
/** fold: label of the folded technical blocks; headings: 'doc' keeps the source's levels (an agent's document,
 *  client/src/documentsview.ts), else they start at h3 (no giant title in a message). */
export interface MdOpts { fold?: string; headings?: 'doc' }

export function renderMarkdown(src: string, text: TextRenderer, opts?: MdOpts): DocumentFragment {
  const root = document.createDocumentFragment();
  const stack: Parent[] = [root];
  const top = () => stack[stack.length - 1];
  const lines = src.split(/\r?\n/);
  let quotes = 0; // open blockquotes: only the outermost one gets a copy button
  for (const t of md.parse(src, {})) {
    if (BLOCK[t.type]) {
      const el = document.createElement(BLOCK[t.type]);
      if (t.type === 'blockquote_open' && quotes++ === 0) { const b = copyBtn(copyText(t, lines)); if (b) { el.classList.add('md-cq'); el.appendChild(b); } }
      if (t.type === 'ordered_list_open' && t.attrGet('start')) el.setAttribute('start', String(Number(t.attrGet('start'))));
      // "tight" lists: markdown-it hides the paragraphs, we don't create them
      if (t.type === 'paragraph_open' && t.hidden) { stack.push(top()); continue; }
      top().appendChild(el); stack.push(el);
    } else if (t.type === 'heading_open') {
      const lv = Number(t.tag.slice(1)), el = document.createElement(`h${opts?.headings === 'doc' ? lv : Math.min(6, Math.max(3, lv + 2))}`); // no giant h1 in a message
      top().appendChild(el); stack.push(el);
    } else if (t.type.endsWith('_close')) { if (t.type === 'blockquote_close') quotes--; if (stack.length > 1) stack.pop(); }
    else if (t.type === 'inline') inline(t.children ?? [], top(), text);
    else if (t.type === 'fence' || t.type === 'code_block') {
      const pre = document.createElement('pre'), code = document.createElement('code');
      const src = t.content.replace(/\n$/, '');
      const segs = t.type === 'fence' ? highlight(src, t.info) : null;
      if (!segs) code.textContent = src;
      else for (const s of segs) {
        if (!s.cls) { code.append(document.createTextNode(s.text)); continue; }
        const span = document.createElement('span'); span.className = `hl-${s.cls}`; span.textContent = s.text; code.appendChild(span);
      }
      pre.appendChild(code);
      // The button sits beside the <pre>, not in it: a scrolled-sideways block keeps it in its corner.
      const b = copyBtn(copyText(t, lines));
      let block: Element = pre;
      if (b) { block = document.createElement('div'); block.className = 'md-cb'; block.append(pre, b); }
      if (!opts?.fold) top().appendChild(block);
      else {
        const d = document.createElement('details'), sm = document.createElement('summary');
        d.className = 'tech-fold'; sm.textContent = opts.fold; d.append(sm, block); top().appendChild(d);
      }
    } else if (t.type === 'hr') top().appendChild(document.createElement('hr'));
  }
  return root;
}
