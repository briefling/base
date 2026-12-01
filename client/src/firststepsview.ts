// « Premiers pas » block at the top of a space's Bar: the person's checklist kept by the hub
// (hub/src/firststeps.ts), four lines in business words (invite the team, plug in an assistant, say hello at the Bar,
// open a first thread), each leading to its screen; ticked by the hub (`firststeps.updated`), never by a click here. Once all
// are done it folds into one line, which « Hide » removes on this device until the tutorial is relaunched from the
// sidebar menu (`firststeps.restart`). Fallback when no assistant is connected: « plug in an assistant first ».
// A module in its own file (rule mwteqht0db76ec3f1d11): main.ts only places `el(space)`, the menu entry and the frames.
// Pure rules: client/src/firststeps.ts.
import type { HubFrame } from '../../protocol/frames.ts';
import type { FirstStep, FirstSteps } from '../../protocol/firststeps.ts';
import { fsCount, fsHiddenKey, fsMode, fsNoAgent, fsRows, type FsTarget } from './firststeps.ts';
import type { UiKit } from './modules.ts';
import { lang } from './i18n.ts';

export interface FirstStepsModule {
  /** The space synced: read my checklist there. */
  synced(space: string): void;
  /** `firststeps.updated` (true = handled; the caller renders). */
  frame(f: HubFrame): boolean;
  /** The block for the top of the Bar (null = nothing to show). */
  el(space: string): HTMLElement | null;
  /** The menu's « Relaunch the tutorial »: a fresh checklist in `space`, then its Bar. */
  restart(space: string): Promise<void>;
}

export function firstStepsModule(k: UiKit, x: {
  /** An agent of the space is connected now. */
  agentOn(space: string): boolean;
  /** I may open the space's Settings. */
  admin(space: string): boolean;
  /** Opens a screen: Settings › Members / Agents, or the Bar with its composer focused. */
  go(space: string, where: FsTarget): void;
  /** The relaunch failed: the app's error line. */
  fail(text: string): void;
  /** Opens a Lounge topic of the space (the checklist's « Bienvenue » topic, hub/src/welcome.ts). */
  topic(space: string, id: string): void;
}): FirstStepsModule {
  const { h, icon, t } = k;
  const by = new Map<string, FirstSteps | null>();
  const hidden = (space: string) => { try { return localStorage.getItem(fsHiddenKey(space)); } catch { return null; } };
  const hide = (space: string, at: number) => { try { localStorage.setItem(fsHiddenKey(space), String(at)); } catch { /* storage off */ } k.render(); };

  async function synced(space: string) {
    // `lang`: the hub opens the « Bienvenue » topic at this first read, in my language.
    const r = await k.request({ type: 'firststeps.get', space, lang: lang() }, 8000);
    if (r?.type === 'firststeps.state') { by.set(space, r.steps); k.render(); }
  }

  const TITLE: Record<FirstStep, 'fs_invite' | 'fs_agent' | 'fs_lounge' | 'fs_plan' | 'fs_board'> = { invite: 'fs_invite', agent: 'fs_agent', lounge: 'fs_lounge', plan: 'fs_plan', board: 'fs_board' };
  const HINT: Record<FirstStep, 'fs_invite_hint' | 'fs_agent_hint' | 'fs_lounge_hint' | 'fs_plan_hint' | 'fs_board_hint'> = { invite: 'fs_invite_hint', agent: 'fs_agent_hint', lounge: 'fs_lounge_hint', plan: 'fs_plan_hint', board: 'fs_board_hint' };

  function el(space: string): HTMLElement | null {
    const s = by.get(space);
    const mode = fsMode(s, hidden(space));
    if (!s || mode === 'hidden') return null;
    const agentOn = x.agentOn(space), admin = x.admin(space);
    const rows = fsRows(s, { admin, agentOn });
    const { n, total } = fsCount(rows);
    const list = h('ol', { class: 'fs-list' }, ...rows.map((r, i) => {
      const act = r.done || r.blocked || !r.target ? null : r.target;
      const body = [h('span', { class: `fs-mark${r.done ? ' done' : ''}`, 'aria-hidden': 'true' }, r.done ? icon('check', 13) as unknown as Node : String(i + 1)),
        h('span', { class: 'fs-txt' }, h('span', { class: 'fs-tl' }, h('b', {}, t(TITLE[r.step])), r.optional ? h('span', { class: 'fs-opt' }, t('fs_optional')) : null),
          r.done ? null : h('span', { class: 'fs-hint' }, r.blocked ? t('fs_plan_wait') : !r.target ? t('fs_ask_admin') : t(HINT[r.step]))),
        act ? icon('chevronRight', 14) as unknown as Node : null];
      const cls = `fs-row${r.done ? ' done' : ''}${r.next ? ' next' : ''}`;
      return h('li', {}, act
        ? h('button', { type: 'button', class: cls, 'data-k': `fs:${r.step}`, onclick: () => r.step === 'lounge' && s.welcome ? x.topic(space, s.welcome) : x.go(space, act) }, ...body)
        : h('div', { class: cls, 'data-k': `fs:${r.step}`, ...(r.done ? { 'aria-label': `${t(TITLE[r.step])} : ${t('fs_done_line')}` } : {}) }, ...body));
    }));
    const noAgent = fsNoAgent(s, agentOn) ? h('p', { class: 'fs-noagent', 'data-k': 'fs-noagent' }, icon('info', 13) as unknown as Node,
      h('span', {}, t(admin ? 'fs_no_agent' : 'fs_no_agent_member')),
      admin && typeof s.done.agent === 'number' ? h('button', { type: 'button', class: 'linkbtn', onclick: () => x.go(space, 'agents') }, t('fs_no_agent_see')) : null) : null;
    if (mode === 'folded') {
      return h('div', { class: 'fs-zone', 'data-k': 'fsteps' }, h('details', { class: 'fsteps folded' },
        h('summary', {}, icon('chevronRight', 12) as unknown as Node, icon('check', 13) as unknown as Node, h('span', { class: 'fs-t' }, t('fs_all_done')),
          h('button', { type: 'button', class: 'linkbtn fs-hide', 'data-k': 'fs-hide', onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); hide(space, s.at); } }, t('fs_hide'))),
        list));
    }
    return h('div', { class: 'fs-zone', 'data-k': 'fsteps' }, h('section', { class: 'fsteps', 'aria-label': t('fs_title') },
      h('div', { class: 'fs-head' }, h('span', { class: 'fs-t' }, t('fs_title')), h('span', { class: 'fs-n' }, t('fs_count', { n, total })),
        h('span', { class: 'fs-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.round(100 * n / total)}%` })),
        // « Hide » at any time, steps done or not: until « Relaunch the tutorial ».
        h('button', { type: 'button', class: 'linkbtn fs-hide', 'data-k': 'fs-hide', onclick: () => hide(space, s.at) }, t('fs_hide'))),
      noAgent, list));
  }

  async function restart(space: string) {
    try { localStorage.removeItem(fsHiddenKey(space)); } catch { /* storage off */ }
    const r = await k.request({ type: 'firststeps.restart', space, lang: lang() }, 8000, true);
    if (r?.type === 'firststeps.state') { by.set(space, r.steps); if (r.steps?.welcome) x.topic(space, r.steps.welcome); else x.go(space, 'lounge'); }
    else x.fail(r?.type === 'error' ? k.errText(r.code) : t('rm_err_timeout'));
  }

  function frame(f: HubFrame): boolean {
    if (f.type !== 'event' || f.event !== 'firststeps.updated') return false;
    by.set(f.data.space, f.data.steps);
    return true;
  }

  return { synced: space => void synced(space), frame, el, restart };
}
