// Dependencies between threads, client side (hub/src/after.ts): the banner of a thread that waits for others. The
// « After: » switches of its card live with the thread card (cards.ts proposeEl).
import type { PublicThread } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the thread waits for, the finished ones ticked; one closed without finishing asks a lead to launch it anyway
 *  (state Your turn). A lead may also launch it while it waits. Null when it waits for nothing. */
export function afterBanner(kit: UiKit, f: PublicThread, open: (id: string) => void) {
  const { h, t } = kit;
  if (!f.after?.length) return null;
  const dropped = f.after.filter(d => d.state === 'dropped');
  const item = (d: NonNullable<PublicThread['after']>[number]) => {
    const x = d.card ? undefined : kit.thread(d.id);
    const label = h('span', { class: `af-t af-${d.state}` }, d.state === 'done' ? '✓ ' : '', d.card ? t('after_card') : '', d.title);
    return x ? h('a', { href: '#', 'data-k': `after:${d.id}`, onclick: (e: Event) => { e.preventDefault(); open(x.id); } }, label) : h('span', { 'data-k': `after:${d.id}` }, label);
  };
  const go = kit.trusted(f.space) ? h('button', { class: `btn ${dropped.length ? 'pri' : 'ghost'}`, 'data-k': 'after-go', title: t('after_go_title', { agent: cap(f.owner) }),
    onclick: () => kit.send({ type: 'action', thread: f.id, kind: 'after_go' }) }, t(dropped.length ? 'after_go' : 'after_go_now')) : null;
  return h('div', { class: `await after${dropped.length ? ' dropped' : ''}`, role: 'status', 'data-k': 'after-banner' },
    h('div', { class: 'aw-t' }, h('b', {}, dropped.length ? t('after_dropped_b', { title: dropped.map(d => d.title).join(', ') }) : t('after_wait_b', { agent: cap(f.owner) })),
      ...f.after.flatMap((d, i) => i ? [', ', item(d)] : [item(d)])),
    go);
}
