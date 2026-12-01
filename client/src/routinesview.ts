// Routines in the Reminders view (protocol/routines.ts): the « Routines » tile's pane, the routines of a list, and the
// next run of each one, greyed, in Today and Scheduled. A row has no box to check: the agent's face with ↻, the name,
// « Mon–Fri 08:30 · Agent · last run » and ↳ the topic of that run. Every member reads a routine (instruction
// included); the space admins who are leads also create, edit, pause, run and delete (the hub checks again). Pure
// parts: client/src/routines.ts. Plugged by client/src/remindersview.ts.
import { INBOX, type ListColor } from '../../protocol/reminders.ts';
import { ROUTINES_MAX, ROUTINE_INSTRUCTION_MAX, ROUTINE_NAME_MAX, routineList, type Routine } from '../../protocol/routines.ts';
import type { HubFrame } from '../../protocol/frames.ts';
import type { UiKit } from './modules.ts';
import type { Key } from './i18n.ts';
import { hasKey } from './i18n.ts';
import { activeRoutines, daysText, editRoutine, newRoutine, nextRuns, routineFormError, routinePayload, routinesShown, toggleDay, type RoutineForm } from './routines.ts';

type ListRef = { id: string; name: string; color: ListColor };
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

export function routinesPart(k: UiKit, go: (space: string, sel: string) => void) {
  const { h, icon, t } = k;
  const data = new Map<string, Routine[]>();
  const loading = new Set<string>();
  let open = '';                       // routine unfolded (instruction, actions)
  let edit: RoutineForm | null = null; // editor: a new routine (no id) or an edit
  let delAsk = ''; let delTimer = 0;
  let busy = '';                       // frame type in flight
  let err = '';

  const canEdit = (space: string) => !!k.isAdmin?.(space) && k.trusted(space);
  const agentsOf = (space: string) => k.people(space).filter(p => p.kind === 'agent' && !p.gone).map(p => p.id);
  const dayNames = () => ['', ...[1, 2, 3, 4, 5, 6, 7].map(d => t(`rt_day_${d}` as Key))];
  const errOf = (code: string) => { const x = `rt_err_${code}`; return hasKey(x) ? t(x as Key) : k.errText(code); };
  const focus = (key: string) => setTimeout(() => (document.querySelector(`[data-k="${key}"]`) as HTMLInputElement | null)?.focus(), 0);

  /** Asked on entry when unknown, and again on every sync (`force`: a reconnection must not wait for a lost answer). */
  async function load(space: string, force = false) {
    if (loading.has(space) && !force) return;
    loading.add(space);
    const r = await k.request({ type: 'routine.list', space }, 8000);
    loading.delete(space);
    if (r?.type === 'routine.list') { data.set(space, r.routines); k.render(); }
  }
  /** A write: its answer is the fresh list; a refusal says why in plain words. */
  async function write(space: string, f: { type: string; [x: string]: unknown }): Promise<boolean> {
    busy = String(f.type); err = ''; k.render();
    const r = await k.request({ ...f, space }, 10_000, true);
    busy = '';
    if (r?.type === 'routine.list') data.set(space, r.routines);
    else err = r?.type === 'error' ? errOf(r.code) : t('rm_err_timeout');
    k.render();
    return r?.type === 'routine.list';
  }

  // ---------------------------------------------------------------- rows
  /** The agent's face with ↻ in a corner: a task that comes back, never a box to check. */
  function face(space: string, agent: string) {
    const src = k.personAvatar(agent, 'agent', space);
    return h('span', { class: 'rt-av', 'aria-hidden': 'true' },
      src ? h('img', { class: 'av-img', src, alt: '', draggable: 'false' }) : h('span', { class: 'rt-ini' }, cap(agent).slice(0, 1)),
      h('span', { class: 'rt-badge' }, icon('routine', 9) as unknown as Node));
  }
  const when = (r: Routine) => `${daysText(r.days, dayNames(), t('rt_every_day'))} ${r.time}`;
  function lastText(r: Routine) {
    const l = r.lastRun;
    return l ? t('rt_last', { when: k.since(l.at), result: t(`rt_res_${l.result}` as Key) }) : t('rt_never');
  }
  /** « ↳ Topic: <title> » of the last run; none when that topic is not visible (archived, unknown to this tab). */
  function runLink(r: Routine) {
    const id = r.lastRun?.thread, th = id ? k.thread(id) : undefined;
    if (!id || !th) return null;
    return h('button', { class: 'linkbtn rm-src', type: 'button', 'data-t': 'rt-src', onclick: (ev: Event) => { ev.stopPropagation(); k.goMessage(id, null); } },
      '↳ ', t('rm_src_topic', { title: th.title }));
  }
  const sep = (xs: (Node | string)[]) => xs.flatMap((m, i) => i ? [h('span', { class: 'rm-sep' }, '·'), m] : [m]);

  function row(space: string, r: Routine, lists: ListRef[], showList: boolean) {
    const isOpen = open === r.id && !(edit && edit.id === r.id), l = lists.find(x => x.id === routineList(r, lists.map(y => y.id)));
    const meta = [h('span', { class: 'rt-when' }, when(r)), cap(r.agent), h('span', { class: `rt-lastl${r.lastRun && r.lastRun.result !== 'started' ? ' rt-skip' : ''}` }, lastText(r)),
      ...(showList && l ? [h('span', { class: `rm-inlist rm-c-${l.color}` }, l.name)] : []),
      ...(r.active ? [] : [h('span', { class: 'sp-tag unknown' }, t('rt_paused'))])];
    if (edit && edit.id === r.id) return editor(space, lists);
    return h('div', { class: `rm-row rt-row${r.active ? '' : ' off'}${isOpen ? ' open' : ''}`, 'data-routine': r.id, 'data-k': `rt-r-${r.id}`, role: 'listitem' },
      face(space, r.agent),
      h('div', { class: 'rm-body rt-body', onclick: () => { open = isOpen ? '' : r.id; delAsk = ''; err = ''; k.render(); } },
        h('div', { class: 'rm-t' }, r.name),
        isOpen ? h('div', { class: 'rt-ins', 'data-k': `rt-ins-${r.id}` }, h('span', { class: 'label' }, t('rt_instruction')), h('div', { class: 'rt-inst' }, r.instruction)) : null,
        h('div', { class: 'rm-meta' }, ...sep(meta)),
        runLink(r),
        isOpen ? actions(space, r) : null));
  }
  function actions(space: string, r: Routine) {
    if (!canEdit(space)) return h('div', { class: 'rt-ro', 'data-k': 'rt-ro' }, t('rt_readonly'));
    const off = !!busy;
    const stop = (fn: () => void) => (ev: Event) => { ev.stopPropagation(); fn(); };
    return h('div', { class: 'rm-eact rt-act', onclick: (ev: Event) => ev.stopPropagation() },
      h('button', { class: 'btn', type: 'button', disabled: off, 'data-k': `rt-run-${r.id}`, onclick: stop(() => void write(space, { type: 'routine.run', id: r.id })) },
        busy === 'routine.run' ? t('rt_running') : t('rt_run')),
      h('button', { class: 'btn ghost', type: 'button', disabled: off, 'data-k': `rt-pause-${r.id}`,
        onclick: stop(() => void write(space, routinePayload({ ...editRoutine(r), active: !r.active }, space, ''))) }, t(r.active ? 'rt_pause' : 'rt_resume')),
      h('button', { class: 'btn ghost', type: 'button', disabled: off, 'data-k': `rt-edit-${r.id}`, onclick: stop(() => { edit = editRoutine(r); err = ''; k.render(); focus('rt-name'); }) }, t('rt_edit')),
      h('span', { class: 'rm-grow' }),
      h('button', { class: 'btn ghost rm-del', type: 'button', disabled: off, 'data-k': `rt-del-${r.id}`, onclick: stop(() => {
        if (delAsk !== r.id) { delAsk = r.id; clearTimeout(delTimer); delTimer = window.setTimeout(() => { delAsk = ''; k.render(); }, 10_000); k.render(); return; }
        delAsk = ''; open = ''; void write(space, { type: 'routine.delete', id: r.id, version: r.version });
      }) }, icon('trash', 14) as unknown as Node, delAsk === r.id ? t('rt_delete_confirm') : t('rt_delete')));
  }

  /** Its next run in Today or Scheduled: greyed, no box; a click opens it in the Routines tile. */
  function nextRow(space: string, r: Routine, withDay: string | null) {
    return h('div', { class: 'rm-row rt-row rt-next', 'data-k': `rt-next-${r.id}`, role: 'listitem' },
      face(space, r.agent),
      h('div', { class: 'rm-body rt-body', onclick: () => { open = r.id; edit = null; go(space, 'routines'); } },
        h('div', { class: 'rm-t' }, r.name),
        h('div', { class: 'rm-meta' }, ...sep([h('span', { class: 'rt-when' }, icon('routine', 12) as unknown as Node, withDay ? `${withDay}, ${r.time}` : r.time), cap(r.agent), t('rt_next')]))));
  }

  // ---------------------------------------------------------------- editor
  function editor(space: string, lists: ListRef[]) {
    const f = edit!, agents = agentsOf(space);
    const set = (g: RoutineForm) => { edit = g; err = ''; k.render(); };
    const missing = routineFormError(f, agents);
    const field = (label: string, el: HTMLElement, hint?: string) => h('label', { class: 'rm-f' }, h('span', { class: 'label' }, label), el, hint ? h('span', { class: 'sp-hint' }, hint) : null);
    const ins = h('textarea', { class: 'rm-en', rows: 5, maxlength: ROUTINE_INSTRUCTION_MAX, 'data-k': 'rt-instruction', placeholder: t('rt_instruction_ph'), 'aria-label': t('rt_instruction'),
      oninput: (e: Event) => { edit = { ...edit!, instruction: (e.target as HTMLTextAreaElement).value }; } }) as HTMLTextAreaElement;
    ins.value = f.instruction;
    const save = async () => {
      const cur = edit!; if (routineFormError(cur, agents)) { k.render(); return; }
      if (await write(space, routinePayload(cur, space, ''))) { edit = null; k.render(); }
    };
    return h('div', { class: 'rm-row rt-row open rt-editrow', 'data-k': 'rt-editor' },
      face(space, f.agent),
      h('div', { class: 'rm-edit', onclick: (ev: Event) => ev.stopPropagation() },
        h('input', { class: 'rm-et', 'data-k': 'rt-name', value: f.name, maxlength: ROUTINE_NAME_MAX, placeholder: t('rt_name_ph'), 'aria-label': t('rt_name'), autocomplete: 'off',
          oninput: (e: Event) => { edit = { ...edit!, name: (e.target as HTMLInputElement).value }; },
          onchange: () => k.render() }),
        field(t('rt_instruction'), ins, t('rt_instruction_hint')),
        h('div', { class: 'rm-fields' },
          field(t('rt_agent'), h('select', { 'data-k': 'rt-agent', onchange: (e: Event) => set({ ...edit!, agent: (e.target as HTMLSelectElement).value }) },
            ...agents.map(a => h('option', { value: a, selected: a === f.agent }, cap(a))))),
          field(t('rt_time'), h('input', { type: 'time', 'data-k': 'rt-time', value: f.time, onchange: (e: Event) => set({ ...edit!, time: (e.target as HTMLInputElement).value }) }), t('rt_time_hint')),
          field(t('rm_list_label'), h('select', { 'data-k': 'rt-list', onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; const { list: _l, ...rest } = edit!; set(v === INBOX ? rest : { ...rest, list: v }); } },
            ...lists.map(l => h('option', { value: l.id, selected: l.id === routineList(f, lists.map(x => x.id)) }, l.name))))),
        h('div', { class: 'rt-days', role: 'group', 'aria-label': t('rt_days') }, ...[1, 2, 3, 4, 5, 6, 7].map(d =>
          h('label', { class: 'sp-check' }, h('input', { type: 'checkbox', checked: f.days.includes(d), 'data-k': `rt-day-${d}`, onchange: () => set(toggleDay(edit!, d)) }), t(`rt_day_${d}` as Key)))),
        h('label', { class: 'sp-check' }, h('input', { type: 'checkbox', checked: f.active, 'data-k': 'rt-active', onchange: (e: Event) => set({ ...edit!, active: (e.target as HTMLInputElement).checked }) }), t('rt_active')),
        h('label', { class: 'sp-check' }, h('input', { type: 'checkbox', checked: f.radar === true, 'data-k': 'rt-radar', onchange: (e: Event) => { const { radar: _r, ...rest } = edit!; set((e.target as HTMLInputElement).checked ? { ...rest, radar: true } : rest); } }), t('rt_radar')),
        h('div', { class: 'rm-eact' },
          missing ? h('span', { class: 'sp-state', 'data-k': 'rt-missing' }, t(`rt_missing_${missing}` as Key)) : null,
          h('span', { class: 'rm-grow' }),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => { edit = null; err = ''; k.render(); } }, t('cancel')),
          h('button', { class: 'btn pri', type: 'button', 'data-k': 'rt-save', disabled: !!busy, onclick: () => void save() }, busy === 'routine.save' ? t('saving') : t('rt_save')))));
  }

  // ---------------------------------------------------------------- panes
  /** The Routines tile, or the routines of a list (under its reminders): rows, then « New routine » for who may. */
  function section(space: string, sel: string, lists: ListRef[]) {
    const rs = data.get(space), tile = sel === 'routines';
    const shown = rs ? routinesShown(rs, sel, lists.map(l => l.id)) : [];
    const editing = edit && !edit.id ? editor(space, lists) : null;
    const may = canEdit(space) && (rs?.length ?? 0) < ROUTINES_MAX && !!agentsOf(space).length;
    if (!tile && !shown.length && !editing && !may) return null;
    const adder = editing ?? (may ? h('button', { class: 'btn ghost rm-addlist rt-new', type: 'button', 'data-k': 'rt-new', disabled: !!busy,
      onclick: () => { const ag = agentsOf(space); edit = newRoutine(ag[0], sel.startsWith('list:') ? sel.slice(5) : INBOX); open = ''; err = ''; k.render(); focus('rt-name'); } },
      icon('plus', 14) as unknown as Node, t('rt_add')) : null);
    return h('div', { class: `rt-sec${tile ? ' rt-tile' : ''}`, 'data-k': tile ? 'rt-pane' : 'rt-listsec' },
      tile ? h('p', { class: 'rt-intro' }, t('rt_intro')) : h('div', { class: 'rm-day label' }, t('rm_s_routines')),
      !rs ? h('div', { class: 'rm-empty' }, t('rt_loading'))
        : h('div', { class: 'rm-rows', role: 'list' }, ...shown.map(r => row(space, r, lists, tile))),
      rs && tile && !shown.length && !editing ? h('div', { class: 'rm-empty', 'data-k': 'rt-none' }, t('rt_none')) : null,
      adder,
      err ? h('div', { class: 'err', role: 'status', 'data-k': 'rt-err' }, err) : null);
  }

  return {
    load,
    loaded: (space: string) => data.has(space),
    count: (space: string) => activeRoutines(data.get(space) ?? []),
    any: (space: string) => (data.get(space)?.length ?? 0) > 0,
    canEdit,
    /** Next runs of the space (soonest first). */
    next: (space: string) => nextRuns(data.get(space) ?? [], Date.now()),
    nextRow, section,
    frame(f: HubFrame): boolean {
      if (f.type === 'event' && f.event === 'routine.updated') { data.set(f.data.space, f.data.routines); return true; }
      return false;
    },
    leave() { open = ''; edit = null; delAsk = ''; err = ''; },
  };
}
