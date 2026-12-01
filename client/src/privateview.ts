// « Private » switch of a Lounge topic (Thread.access, hub/src/private.ts): in the new topic's composer and in the
// topic's header (its author only), and the lock everyone let in sees. The hub decides who sees what; this file only
// shows it and sends `private.set`.
import type { PublicThread } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';

type Kit = Pick<UiKit, 'h' | 'icon' | 't' | 'me' | 'personName' | 'send'>;

/** A conversation of the space hidden from everyone it does not name. */
export const isPrivate = (f: Pick<PublicThread, 'access'>): boolean => !!f.access;
/** Its author may switch it (a human-started topic, never General). */
export const canSwitch = (f: PublicThread, me: string): boolean => f.kind === 'topic' && !f.general && !f.memoryReview && !f.authorAgent && f.author === me;

/** The switch itself (role switch), `data-k` for the e2e. */
export function privateSwitch(k: Kit, on: boolean, go: () => void, key: string): HTMLElement {
  return k.h('button', { type: 'button', class: `switch priv-sw${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(on), title: k.t('priv_switch_hint'),
    'data-k': key, onclick: go }, k.h('span', { class: 'sw-track' }, k.h('span', { class: 'sw-knob' })), k.t('priv_switch'));
}

/** Header of a topic: its author gets the switch; anyone else let in sees the lock and who is in. */
export function privateHead(k: Kit, f: PublicThread): HTMLElement | null {
  const on = isPrivate(f);
  if (canSwitch(f, k.me())) return privateSwitch(k, on, () => k.send({ type: 'private.set', thread: f.id, on: !on }), 'priv-head');
  return on ? privateBadge(k, f) : null;
}

/** Lock with the people let in, as a tooltip (names known to this tab; the others by their id). */
export function privateBadge(k: Kit, f: PublicThread): HTMLElement {
  const names = (f.access ?? []).map(id => k.personName(id) ?? id).join(', ');
  return k.h('span', { class: 'priv-badge', title: k.t('priv_badge', { names }), 'aria-label': k.t('priv_badge', { names }), 'data-k': 'priv-badge' }, k.icon('lock', 13));
}
