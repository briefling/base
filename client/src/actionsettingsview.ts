// Settings › Actions (space admins): who may do what, how many at once. One card per action of the space, read-only
// (name, state free or taken from the live action locks, usage rule, allowed agents, N at once, human go, last take,
// history) until « Edit » opens its form in the card (allowed agents are set only here); then the actions agents
// proposed (`propose_action` cards still open in the conversations this tab has loaded), approved or refused here like
// on the card (`action.decide`), and « + New action ». Everything but the decisions edits the space form, saved by the
// Settings' save bar.
import type { ActionLock, ActionTake, Message, PublicThread } from '../../protocol/frames.ts';
import { ACTION_MAX_HOLDERS, MAX_RESOURCES, RESOURCE_RULE_MAX, RESOURCE_TYPES, validResourceRule } from '../../protocol/frames.ts';
import { duration } from './details.ts';
import { quote, type Key } from './i18n.ts';
import { actionKey } from './locks.ts';
import type { UiKit } from './modules.ts';
import { addResource, removeResource, resourceOf, setActionAgent, setResource, type ResourceRow, type SpaceForm } from './spaces.ts';

export interface ActionsTabCtx {
  f: SpaceForm;
  set(g: SpaceForm): void;
  form(): SpaceForm;
  /** The saved space (null: new space, nothing taken nor proposed yet). */
  space: string | null;
}
export interface ActionsShared {
  threads: Map<string, PublicThread>;
  msgs: Map<string, Map<string, Message>>;
  actions: Map<string, ActionLock>;
}
export interface ActionsTab {
  el(c: ActionsTabCtx): HTMLElement;
}

const AC_ERR: Record<string, Key> = { exists: 'ac_err_exists', too_many: 'ac_err_too_many', forbidden: 'ac_err_forbidden', closed: 'ac_err_closed' };

export function actionsTabModule(k: UiKit, S: ActionsShared, d: { cap(s: string): string; whenShort(ms: number): string; openThread(space: string, th: PublicThread): void }): ActionsTab {
  const { h, t, tn, render } = k;
  const { cap, whenShort } = d;
  const busy = new Set<string>(), errs = new Map<string, string>();

  const name = (id: string) => k.personName(id) ?? t('a_member_cap');
  const threadLink = (space: string, id: string) => {
    const th = S.threads.get(id);
    return th ? h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); d.openThread(space, th); } }, quote(th.title)) : h('span', {}, t('another_thread'));
  };
  /** History of an action (ActionLock.log, newest first): who took it, from which thread, for whom, when, how long. */
  function takesOf(space: string, log: ActionTake[], i: number) {
    if (!log.length) return null;
    const row = (x: ActionTake) => h('li', { class: 'sp-take' }, h('b', {}, cap(x.agent)), threadLink(space, x.thread),
      x.by ? h('span', {}, x.go && x.via ? t('act_take_go_via', { name: name(x.by), agent: cap(x.via) }) : t(x.go ? 'act_take_go' : 'act_take_for', { name: name(x.by) })) : null,
      h('span', { class: 'sp-take-when' }, x.end === undefined ? t('act_take_running', { at: whenShort(x.at) })
        : t('act_take_span', { at: whenShort(x.at), end: whenShort(x.end), len: duration(x.end - x.at) })));
    return h('details', { class: 'sp-takes', 'data-k': `sp-takes-${i}` }, h('summary', {}, tn('act_takes', log.length)),
      h('ul', {}, ...log.slice().reverse().map(row)));
  }
  /** Free, or taken by which agents (live lock of the space). */
  function stateOf(lock: ActionLock | undefined) {
    const held = lock?.holders.length ?? 0;
    return held ? h('span', { class: 'sp-tag act-held', 'data-k': 'act-state' }, t('act_held', { agents: [...new Set(lock!.agents)].map(cap).join(', ') }))
      : h('span', { class: 'sp-tag ok act-free', 'data-k': 'act-state' }, t('act_free'));
  }

  // Cards open in edit mode (index → the row as it was when « Edit » was clicked, for Cancel; null = a new action,
  // Cancel removes it). Reset when another space's settings are shown.
  let editing = new Map<number, ResourceRow | null>(), editSpace: string | null = null;
  const close = (i: number) => { editing.delete(i); render(); };
  /** Drops card i from the open set and shifts the ones after it (the form's rows shift too). */
  const dropAt = (i: number) => { editing = new Map([...editing].filter(([j]) => j !== i).map(([j, r]) => [j > i ? j - 1 : j, r])); };

  /** Read mode: name, state, Edit; rule; three tags (agents, N at once, human go); last take on one line; history folded. */
  function view(c: ActionsTabCtx, i: number) {
    const r = c.f.resources[i];
    const lock = c.space ? S.actions.get(actionKey({ space: c.space, action: resourceOf(r) })) : undefined;
    const log = lock?.log ?? [], last = log[log.length - 1];
    return h('div', { class: 'sp-res act-card', 'data-k': `sp-res-${i}` },
      h('div', { class: 'act-top' }, h('code', { class: 'act-name' }, resourceOf(r)), c.space ? stateOf(lock) : null,
        h('button', { class: 'btn ghost act-edit', type: 'button', 'data-k': `act-edit-${i}`, 'aria-label': t('act_edit_aria', { name: resourceOf(r) }),
          onclick: () => { editing.set(i, { ...r, agents: [...r.agents] }); render(); } }, t('act_edit'))),
      r.rule ? h('div', { class: 'act-rule' }, r.rule) : null,
      h('div', { class: 'act-tags', 'data-k': `act-tags-${i}` },
        h('span', { class: 'act-attr' }, r.agents.length ? r.agents.map(cap).join(', ') : t('act_all_agents')),
        h('span', { class: 'act-attr' }, t('act_n', { n: r.max })),
        r.go ? h('span', { class: 'act-attr go' }, t('act_go_tag')) : null),
      c.space ? h('div', { class: 'act-last', 'data-k': `act-last-${i}` }, ...(last
        ? [t('act_last', { when: whenShort(last.at), agent: cap(last.agent) }), ' · ', threadLink(c.space, last.thread), last.by ? ` · ${t(last.go ? 'act_take_go' : 'act_take_for', { name: name(last.by) })}` : '']
        : [t('act_never')])) : null,
      c.space ? takesOf(c.space, log, i) : null);
  }

  /** Edit mode: type and name, usage rule, allowed agents (chips, « All » first, none picked = all), N at once, human go;
   *  OK keeps the edit in the form (the save bar saves), Cancel restores the row (or drops a new one), Remove drops it. */
  function edit(c: ActionsTabCtx, i: number) {
    const r = c.f.resources[i], val = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
    const lock = c.space ? S.actions.get(actionKey({ space: c.space, action: resourceOf(r) })) : undefined;
    const lbl = (k: Key) => h('div', { class: 'act-lbl' }, t(k));
    const chip = (on: boolean, k: string, label: string, go: () => void) =>
      h('button', { class: `act-chip${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on), 'data-k': k, onclick: go }, label);
    return h('div', { class: 'sp-res act-card act-editing', 'data-k': `sp-res-${i}` },
      h('div', { class: 'act-top' }, h('code', { class: 'act-name' }, resourceOf(r) || r.type), c.space ? stateOf(lock) : null),
      lbl('act_type_name'),
      h('div', { class: 'act-tn' },
        h('select', { class: 'sp-res-type', 'aria-label': t('res_type'), onchange: (e: Event) => c.set(setResource(c.form(), i, { type: val(e) })) },
          ...[...new Set<string>([...RESOURCE_TYPES, r.type])].map(x => h('option', { value: x, selected: r.type === x }, x))),
        h('input', { class: 'sp-res-name', value: r.name, 'data-draft': `sp-res-name-${i}`, placeholder: t('res_name_ph'), 'aria-label': t('res_name'),
          maxlength: 48, spellcheck: 'false', autocomplete: 'off', oninput: (e: Event) => c.set(setResource(c.form(), i, { name: val(e) })) })),
      lbl('act_rule_l'),
      h('input', { class: 'sp-res-rule', value: r.rule, 'data-draft': `sp-res-rule-${i}`, placeholder: t('res_rule_ph'), 'aria-label': t('res_rule'),
        maxlength: RESOURCE_RULE_MAX, autocomplete: 'off', oninput: (e: Event) => c.set(setResource(c.form(), i, { rule: val(e) })) }),
      lbl('act_agents_l'),
      h('div', { class: 'act-chips', role: 'group', 'aria-label': t('act_agents_l'), 'data-k': `sp-act-${i}` },
        chip(!r.agents.length, `sp-act-${i}-all`, t('act_all_chip'), () => c.set(setResource(c.form(), i, { agents: [] }))),
        ...c.f.agents.map(a => chip(r.agents.includes(a), `sp-act-${i}-${a}`, cap(a), () => c.set(setActionAgent(c.form(), i, a, !c.form().resources[i].agents.includes(a)))))),
      h('label', { class: 'act-row' }, h('span', {}, t('act_max')),
        h('input', { type: 'number', class: 'sp-num', min: 1, max: ACTION_MAX_HOLDERS, step: 1, inputmode: 'numeric', 'data-k': `sp-act-max-${i}`,
          value: Number.isFinite(r.max) ? r.max : '', oninput: (e: Event) => { const v = val(e); c.set(setResource(c.form(), i, { max: v === '' ? NaN : Number(v) })); } })),
      h('div', { class: 'act-row' }, h('span', { id: `act-go-l-${i}` }, t('act_go')),
        h('button', { type: 'button', class: `switch${r.go ? ' on' : ''}`, role: 'switch', 'aria-checked': String(r.go), 'aria-labelledby': `act-go-l-${i}`, 'data-k': `sp-act-go-${i}`,
          onclick: () => c.set(setResource(c.form(), i, { go: !c.form().resources[i].go })) }, h('span', { class: 'sw-track' }, h('span', { class: 'sw-knob' })))),
      h('div', { class: 'act-btns' },
        h('button', { class: 'btn pri', type: 'button', 'data-k': `act-ok-${i}`, disabled: validResourceRule(r.rule) === null, onclick: () => close(i) }, t('act_ok')),
        h('button', { class: 'btn ghost', type: 'button', 'data-k': `act-cancel-${i}`, onclick: () => {
          const was = editing.get(i);
          if (was) { editing.delete(i); c.set(setResource(c.form(), i, was)); } else { dropAt(i); c.set(removeResource(c.form(), i)); }
        } }, t('cancel')),
        h('button', { class: 'btn ghost sp-rm', type: 'button', 'data-k': `sp-res-rm-${i}`, 'aria-label': t('res_remove', { name: resourceOf(r) }),
          onclick: () => { dropAt(i); c.set(removeResource(c.form(), i)); } }, t('act_remove'))));
  }
  const card = (c: ActionsTabCtx, i: number) => editing.has(i) ? edit(c, i) : view(c, i);

  async function decide(m: Message, ok: boolean) {
    busy.add(m.id); errs.delete(m.id); render();
    const r = await k.request({ type: 'action.decide', thread: m.thread, msg: m.id, ok }, 8000, true);
    busy.delete(m.id);
    if (r?.type !== 'ack') errs.set(m.id, t(AC_ERR[r?.type === 'error' ? r.code : ''] ?? 'ac_err_retry'));
    render();
  }
  /** Open « Add this action? » cards of the space, among the conversations this tab has loaded. */
  function proposals(space: string) {
    const out: Message[] = [];
    for (const [th, ms] of S.msgs) {
      if (S.threads.get(th)?.space !== space) continue;
      for (const m of ms.values()) if (m.newAction?.status === 'open') out.push(m);
    }
    return out.sort((a, b) => a.at - b.at);
  }
  function proposal(space: string, m: Message) {
    const c = m.newAction!, err = errs.get(m.id), th = S.threads.get(m.thread);
    const meta = [c.opts.agents.length ? c.opts.agents.map(cap).join(', ') : t('act_all_agents'), t('act_n', { n: c.opts.max }), c.opts.go ? t('act_go') : t('ac_no_go')].join(' · ');
    return h('div', { class: 'act-card act-prop', 'data-k': `act-prop-${c.name}` },
      h('div', { class: 'act-top' }, h('b', {}, t('act_prop_by', { agent: cap(c.by) })), h('code', {}, c.name), h('span', { class: 'sp-tag' }, t('act_to_approve'))),
      h('div', { class: 'act-rule' }, c.rule), h('div', { class: 'act-last' }, meta, ...(th ? [' · ', h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); d.openThread(space, th); } }, t('act_prop_card'))] : [])),
      c.why ? h('div', { class: 'sp-hint' }, c.why) : null,
      err ? h('div', { class: 'err sp-err', role: 'status' }, err) : null,
      h('div', { class: 'sp-actions act-btns' },
        h('button', { class: 'btn pri', type: 'button', 'data-k': `act-prop-ok-${c.name}`, disabled: busy.has(m.id), onclick: () => void decide(m, true) }, t('ac_approve')),
        h('button', { class: 'btn ghost', type: 'button', 'data-k': `act-prop-no-${c.name}`, disabled: busy.has(m.id), onclick: () => void decide(m, false) }, t('ac_refuse'))));
  }

  function el(c: ActionsTabCtx) {
    const { f } = c;
    if (c.space !== editSpace) { editSpace = c.space; editing = new Map(); }
    for (const j of [...editing.keys()]) if (j >= f.resources.length) editing.delete(j);
    const props = c.space ? proposals(c.space) : [];
    return h('div', { class: 'act-tab' },
      h('section', { class: 'ov-block' }, h('div', { class: 'group label' }, t('par_resources')),
        h('div', { class: 'sp-field sp-res-list' }, ...f.resources.map((_, i) => card(c, i)),
          ...(props.length ? [h('div', { class: 'rd-lbl' }, t('act_props')), ...props.map(m => proposal(c.space!, m))] : []),
          h('button', { class: 'btn ghost sp-res-add', type: 'button', 'data-k': 'sp-res-add', disabled: f.resources.length >= MAX_RESOURCES,
            onclick: () => { editing.set(c.form().resources.length, null); c.set(addResource(c.form())); } }, t('res_add'))),
        h('div', { class: 'sp-hint' }, t('par_resources_hint', { max: MAX_RESOURCES, types: RESOURCE_TYPES.join(', ') }))));
  }
  return { el };
}
