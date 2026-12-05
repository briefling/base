// « Force » on a queued thread (hub/src/force.ts, protocol/force.ts): a lead starts it now, on one place more than
// its agent's limit. In the thread header and the list card's hover menu, leads only; greyed with the reason in its
// tooltip while the thread depends on something else. The hub checks it all again (role and dependencies).
import type { PublicThread } from '../../protocol/frames.ts';
import { forceBlock, type ForceBlock } from '../../protocol/force.ts';
import type { UiKit } from './modules.ts';
import type { Key } from './i18n.ts';

export interface ForceFacts {
  queued(f: PublicThread): boolean;
  parked(f: PublicThread): boolean;
  board(space: string): boolean;
  cap(agent: string): string;
  fail(text: string): void;
}
/** Shown on a thread waiting for its agent: queued, or held back by a dependency (then greyed). Null = no button. */
export function forceState(f: PublicThread, x: Pick<ForceFacts, 'queued' | 'parked' | 'board'>): { block: ForceBlock | null } | null {
  if (f.kind === 'topic' || f.archived || f.state === 'done' || f.state === 'idea') return null;
  const facts = { queued: x.queued(f), after: !!f.after?.length && f.after.some(d => d.state !== 'done'), planOpen: null, board: x.board(f.space), parked: x.parked(f) };
  if (!facts.queued && !facts.after && !facts.parked) return null; // not waiting for its agent: nothing to force
  return { block: forceBlock(facts) };
}

export interface ForceModule { el(f: PublicThread, stop?: (fn: () => void) => (e: Event) => void): HTMLElement | null }
export function forceModule(k: UiKit, x: ForceFacts): ForceModule {
  const { t, icon, h, request, errText, render, trusted } = k;
  const busy = new Set<string>();
  function go(f: PublicThread) {
    if (busy.has(f.id)) return;
    busy.add(f.id); render();
    void request({ type: 'force.start', thread: f.id }, 15_000, true).then(r => {
      busy.delete(f.id);
      if (!r) x.fail(t('rm_err_timeout'));
      else if (r.type === 'error') x.fail(errText(`force_${r.code}`));
      render();
    });
  }
  function el(f: PublicThread, stop?: (fn: () => void) => (e: Event) => void) {
    if (!trusted(f.space)) return null;
    const st = forceState(f, x);
    if (!st) return null;
    const agent = x.cap(f.owner);
    const tip = st.block ? t(`force_block_${st.block}` as Key, { agent }) : t('force_title', { agent });
    const click = () => { if (!st.block && !busy.has(f.id)) go(f); };
    // aria-disabled, not disabled: a disabled button gets no hover, and its tooltip is what tells the lead what blocks it.
    return h('button', { class: `btn ic force${st.block ? ' off' : ''}`, type: 'button', 'data-k': `force:${f.id}`, title: tip, 'aria-label': tip,
      'aria-disabled': st.block || busy.has(f.id) ? 'true' : 'false', onclick: stop ? stop(click) : click }, icon('zap') as unknown as Node);
  }
  return { el };
}
