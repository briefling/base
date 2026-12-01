// Person card (client/src/personcard.ts for the rules): a click on an author's avatar or name, a presence row, the
// « X is working » line or an @ chip opens it; a popover next to what was clicked on a wide screen, a bottom sheet on
// a phone. Its rows open the conversation and close the card. Same UiKit as the module views, plus what only main.ts
// knows (states as shown, how a conversation opens).
import type { PublicThread } from '../../protocol/frames.ts';
import { topicName } from './lounge.ts';
import type { UiKit } from './modules.ts';
import { places, type Who } from './personcard.ts';

export interface PersonCardHost {
  threads(): Iterable<PublicThread>;
  finished(f: PublicThread): boolean;
  running(f: PublicThread): boolean;
  /** Opens the conversation where it lives (a topic in the Lounge, a thread next to it). */
  go(f: PublicThread): void;
  narrow(): boolean;
  /** Function of a person (an agent's is per space). */
  role(p: Who, space: string): string;
  /** Avatar colour class of a person (same as their messages). */
  avatarClass(p: Who): string;
  /** Photo or initial inside an avatar. */
  face(src: string, name: string): Node;
  /** The card opened: other popovers close (presence list). */
  opened(): void;
  /** An agent's identity card in the space (client/src/agentcardsview.ts), null when it has none. */
  idCard?(agent: string, space: string): HTMLElement | null;
}

export interface PersonCardModule {
  /** Attributes making an element open the card of `p` (seen from `space`) on click or Enter. */
  trigger(p: Who, space: string): Record<string, unknown>;
  /** The card, or null when closed. */
  el(): HTMLElement | null;
  close(): void;
  isOpen(): boolean;
}

interface Open extends Who { space: string; up: boolean }
const W = 300, GAP = 6, EDGE = 8;

export function personCardModule(k: UiKit, host: PersonCardHost): PersonCardModule {
  const { h, t, icon, render, me, spaceName, ago, personAvatar, personName } = k;
  let cur: Open | null = null;
  const close = () => { if (!cur) return; cur = null; render(); };
  document.addEventListener('click', e => { if (cur && !(e.target as Element).closest?.('.pc-card, [data-pc]')) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && cur) close(); });

  /** Under the clicked element, flipped above it when there is more room above. The CSP forbids inline styles: the
   *  position goes through CSS variables set with CSSOM on <html> (outside #app, morphdom never touches it). */
  function place(target: Element): boolean {
    const r = target.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight, root = document.documentElement.style;
    const up = vh - r.bottom < Math.min(360, r.top);
    root.setProperty('--pc-x', `${Math.max(EDGE, Math.min(r.left, vw - W - EDGE))}px`);
    root.setProperty('--pc-y', `${up ? vh - r.top + GAP : r.bottom + GAP}px`);
    return up;
  }
  function trigger(p: Who, space: string) {
    const go = (e: Event) => {
      e.stopPropagation();
      const same = cur?.id === p.id && cur.kind === p.kind;
      cur = same ? null : { ...p, space, up: place(e.currentTarget as Element) };
      if (cur) host.opened();
      render();
    };
    return { 'data-pc': `${p.kind}:${p.id}`, role: 'button', tabindex: '0', onclick: go,
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } } };
  }
  const nameOf = (p: Who) => p.kind === 'agent' ? personName(p.id) ?? p.id[0].toUpperCase() + p.id.slice(1)
    : personName(p.id) ?? (p.id === me() ? t('you') : t('member_id', { id: p.id.slice(0, 6) }));
  const title = (f: PublicThread) => f.kind === 'topic' ? topicName(f) : f.title;
  const row = (f: PublicThread, from: string) => h('button', { class: 'pc-row', type: 'button', 'data-k': `pc-row-${f.id}`, title: title(f),
      onclick: (e: Event) => { e.stopPropagation(); cur = null; host.go(f); render(); } },
    icon(f.kind === 'topic' ? 'messageCircle' : 'thread', 14) as unknown as Node,
    h('span', { class: 'pc-tt' }, title(f)),
    f.space !== from ? h('span', { class: 'pc-sp' }, spaceName(f.space)) : null,
    h('span', { class: 'pc-at' }, ago(f.updatedAt)));
  const section = (label: string, list: PublicThread[], from: string) => list.length
    ? [h('div', { class: 'pc-h label' }, label), ...list.map(f => row(f, from))] : [];

  function el() {
    if (!cur) return null;
    const p = cur, name = nameOf(p), role = host.role(p, p.space);
    const pl = places(host.threads(), p, { space: p.space, now: Date.now(), finished: host.finished, running: host.running });
    const w = pl.working[0];
    const body = [
      h('div', { class: 'pc-head' },
        h('div', { class: `avatar pc-av ${host.avatarClass(p)}` }, host.face(personAvatar(p.id, p.kind, p.space), name)),
        h('div', { class: 'pc-id' },
          h('div', { class: 'pc-name' }, h('b', {}, name), h('span', { class: 'm-badge' }, p.kind === 'agent' ? t('agent_badge') : t('pc_human'))),
          role ? h('div', { class: 'pc-role' }, role) : null)),
      w ? h('button', { class: 'pc-now', type: 'button', 'data-k': 'pc-now', onclick: (e: Event) => { e.stopPropagation(); cur = null; host.go(w); render(); } },
        h('span', { class: 'pc-dot', 'aria-hidden': 'true' }), h('span', {}, t('pc_working_on', { title: title(w) }))) : null,
      p.kind === 'agent' ? host.idCard?.(p.id, p.space) ?? null : null,
      ...section(t('pc_open'), pl.open, p.space), ...section(t('pc_recent'), pl.recent, p.space),
      pl.open.length || pl.recent.length ? null : h('div', { class: 'pc-empty' }, t('pc_nothing')),
    ];
    if (host.narrow()) return h('div', { class: 'sheet-wrap', 'data-k': 'pc-sheet' }, h('div', { class: 'scrim', onclick: close }),
      h('div', { class: 'sheet pc-card', role: 'dialog', 'aria-label': name }, ...body,
        h('button', { class: 'sheet-row cancel', type: 'button', onclick: close }, t('pane_close'))));
    return h('div', { class: `pc-card pc-pop ${p.up ? 'up' : ''}`, 'data-k': 'pc-pop', role: 'dialog', 'aria-label': name }, ...body);
  }
  return { trigger, el, close, isOpen: () => !!cur };
}
