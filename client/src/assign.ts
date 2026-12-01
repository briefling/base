// « Assign to <agent> » in the header of a GitLab issue thread (hub/src/glassign.ts writes it): a trusted member picks
// an agent of the space, the hub sets `dev:<agent>` on the issue (created on the project when missing) and removes the
// other assignment label. Display only: the hub checks everything again.
import type { Person, PublicThread } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';
import { canEditLabels } from './labels.ts';

/** `dev:x` / GitLab's scoped `dev::x` -> x (hub `assignedAgent`). */
export const assignedAgent = (label: string): string | null => /^dev::?([a-z][a-z0-9_-]{0,31})$/i.exec(label)?.[1].toLowerCase() ?? null;
/** The agents the issue's labels assign (normally one). */
export const assignedTo = (labels: readonly string[]): string[] => labels.map(assignedAgent).filter((a): a is string => !!a);
/** A trusted member, in a GitLab issue thread of a board-driven space. */
export const canAssign = (f: Pick<PublicThread, 'kind' | 'issue' | 'board'>, boardDriven: boolean, trusted: boolean) =>
  canEditLabels(f, boardDriven, trusted) && f.board!.forge === 'gitlab';
/** The menu: the space's agents (the directory leaves out the backstage one), the one already alone assigned left out. */
export function assignable(people: readonly Person[], labels: readonly string[]): string[] {
  const cur = assignedTo(labels);
  return people.filter(p => p.kind === 'agent' && !p.gone).map(p => p.id).filter(a => !(cur.length === 1 && cur[0] === a));
}

export interface AssignModule { el(f: PublicThread, boardDriven: boolean): HTMLElement | null }
export function assignModule(k: UiKit, cap: (agent: string) => string): AssignModule {
  const { h, t, render, request, errText, people, trusted } = k;
  let open = '';                                                         // thread whose menu is open
  const busy = new Map<string, { agent: string; err: string }>();         // thread -> assignment on its way / its refusal
  if (typeof document !== 'undefined') {
    document.addEventListener('click', e => { if (open && !(e.target as Element).closest?.('.as-wrap')) { open = ''; render(); } });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && open) { open = ''; render(); } });
  }
  function pick(f: PublicThread, agent: string) {
    open = '';
    busy.set(f.id, { agent, err: '' });
    // No answer when accepted (the thread's line and thread.upserted follow); a refusal comes back as an error.
    void request({ type: 'assign.set', thread: f.id, agent }, 30_000, true).then(x => {
      const b = busy.get(f.id);
      if (b?.agent !== agent) return;
      if (x?.type === 'error') b.err = errText(x.code); else busy.delete(f.id);
      render();
    });
    render();
  }
  function el(f: PublicThread, boardDriven: boolean) {
    if (!canAssign(f, boardDriven, trusted(f.space))) return null;
    const labels = f.board!.labels;
    const b = busy.get(f.id);
    if (b && !b.err && assignedTo(labels).join() === b.agent) busy.delete(f.id);   // done: the label is on the issue
    const cur = busy.get(f.id);
    const agents = assignable(people(f.space), labels);
    const now = assignedTo(labels);
    return h('span', { class: 'as-wrap' },
      h('button', { class: `gh-add as-btn${cur && !cur.err ? ' busy' : ''}`, type: 'button', disabled: !!cur && !cur.err, 'aria-expanded': open === f.id ? 'true' : 'false',
        title: t('as_title'), onclick: () => { open = open === f.id ? '' : f.id; if (cur?.err) busy.delete(f.id); render(); } },
        cur && !cur.err ? t('as_busy', { agent: cap(cur.agent) }) : t('as_btn')),
      cur?.err ? h('span', { class: 'as-err', role: 'alert' }, cur.err) : null,
      open === f.id ? h('div', { class: 'gh-pick as-pick', role: 'menu' },
        h('div', { class: 'gh-pick-note gh-pick-head' }, t('as_head')),
        !agents.length ? h('div', { class: 'gh-pick-note' }, t('as_none')) : null,
        ...agents.map(a => h('button', { class: 'gh-pick-row as-row', type: 'button', role: 'menuitem', 'data-agent': a, onclick: () => pick(f, a) },
          h('span', { class: 'gh-pick-name' }, cap(a)),
          now.length && !now.includes(a) ? h('span', { class: 'gh-pick-desc' }, t('as_instead', { agent: now.map(cap).join(', ') })) : null))) : null);
  }
  return { el };
}
