// « Reply » views (client/src/reply.ts for the rules): the Reply button of the hover bar and of the long-press
// sheet, the « Replying to X » banner above the composer (closable, Esc too), and the quote above a reply's text
// (a click jumps to the original, kept even when it was edited or deleted since). main.ts only calls these hooks.
import type { Message, PublicThread } from '../../protocol/frames.ts';
import { canReplyTo } from '../../protocol/reply.ts';
import type { UiKit } from './modules.ts';
import { replyJump, replyPayload, startReply, type Replying } from './reply.ts';

export interface ReplyDeps {
  /** Display name of a message's author, as the feed shows it. */
  who(m: Message): string;
  iconBtn(name: string, text: string, onclick: (e: Event) => void, extra?: Record<string, any>): HTMLElement;
  sheetRow(ic: string, text: string, onclick: () => void): HTMLElement;
  /** Closes the long-press sheet. */
  closeSheet(): void;
  /** Flashes a drawn message once (style.css `.flash`, as for a search result). */
  flash(el: HTMLElement, id: string): void;
}

export function replyModule(k: UiKit, d: ReplyDeps) {
  const { h, t } = k;
  const replying: Replying = new Map();
  const focus = (thread: string) => requestAnimationFrame(() =>
    (document.querySelector(`.composer[data-th="${CSS.escape(thread)}"] textarea`) as HTMLTextAreaElement | null)?.focus());
  const start = (m: Message) => { if (startReply(replying, m, d.who(m))) { k.render(); focus(m.thread); } };
  /** Hover bar button (desktop). */
  const button = (m: Message) => canReplyTo(m) ? d.iconBtn('reply', t('reply'), (e: Event) => { e.stopPropagation(); start(m); }, { class: 'btn ic reply-msg' }) : null;
  /** Long-press sheet row (touch). */
  const row = (m: Message) => canReplyTo(m) ? d.sheetRow('reply', t('reply'), () => { d.closeSheet(); start(m); }) : null;
  /** Clears the reply of a conversation; true when there was one (Esc in the composer). */
  const cancel = (thread: string) => { const had = replying.delete(thread); if (had) k.render(); return had; };
  /** Banner above the composer of `f` while it replies to a message. */
  function banner(f: PublicThread) {
    const r = replying.get(f.id);
    if (!r) return null;
    const name = (r.author.kind === 'human' ? k.personName(r.author.id) : null) ?? r.name;
    return h('div', { class: 'reply-ban', 'data-k': `reply-ban:${f.id}`, role: 'status' },
      k.icon('reply', 14) as unknown as Node,
      h('span', { class: 'rb-t' }, h('b', {}, t('replying_to', { name })), h('span', { class: 'rb-x' }, ` · ${r.text}`)),
      d.iconBtn('x', t('reply_cancel'), () => cancel(f.id), { class: 'btn ic rb-close' }));
  }
  /** Quote above a reply's text: author + frozen excerpt; a click jumps to the original. */
  function quoteEl(m: Message) {
    const j = replyJump(m);
    if (!j || m.deleted) return null;
    const r = m.replyTo!, name = (r.author.kind === 'human' ? k.personName(r.author.id) : null) ?? r.name;
    // Original drawn in the same list (thread, topic or the Lounge feed): scrolled to and flashed in place, the view
    // stays; else opened like a message link (older pages walked back).
    const go = (e: Event) => {
      e.stopPropagation();
      const box = (e.currentTarget as HTMLElement).closest('.msgs, .feed-msgs');
      const el = j.thread === m.thread ? box?.querySelector<HTMLElement>(`[data-k="m:${CSS.escape(j.msg)}"]`) : null;
      if (!el) return k.goMessage(j.thread, j.msg);
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      d.flash(el, j.msg);
    };
    return h('button', { class: 'reply-q', type: 'button', title: t('reply_jump'), onclick: go },
      h('b', {}, name), ' ', h('span', {}, r.text || t('reply_empty')));
  }
  return { button, row, banner, quoteEl, cancel, payload: (thread: string) => replyPayload(replying, thread), sent: (thread: string) => { replying.delete(thread); } };
}
