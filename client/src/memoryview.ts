// Memory view (project memory, protocol/memory.ts): entries agents proposed; review the waiting ones, archive or
// restore, edit tags, approve tag merges. Plain text only (never rendered as Markdown: an entry is agent-written data).
// The hub checks every decision again. Always-on module (client/src/modules.ts): its view, sidebar entry and frames;
// the « Import from repo » block of Settings › Memory also lives here (it shares the notices). Pure parts: memory.ts.
import { SKILL_LIVE_MAX } from '../../protocol/skills.ts';
import { titleOf, agentReviews, MEMORY_LIVE_MAX, type MemoryRun, MEMORY_TAGS_MAX, memoryVolume, type MemoryAction, type MemoryFileError, type MemoryEntry, type MemoryReviewVerdict, type MemoryVocab } from '../../protocol/memory.ts';
import { mailSourceOf } from '../../protocol/exchanges.ts';
import type { HubFrame } from '../../protocol/frames.ts';
import type { SkillFileError, SpaceSkill } from '../../protocol/skills.ts';
import { MEMORY_SECTIONS, defaultSection, skillActionsOf, skillChanges, skillReplaced, skillsImportNotice, skillsShown, tagGroups, upsertSkill, type SkillsState, ofSection, pinAction, pinUsage, sectionCounts, type MemorySection, MEMORY_TABS, actionsOf, compactBlock, counts as memCounts, defaultTab as memDefaultTab, importNotice, parseTags, queued as memQueued, replacedBy, sections as memSections, shown as memShown, tagColumn, untaggedCount, upsertEntry, vocabRows, newerVocab, wokenKey, runBanner, newerRun, type MemoryState, type MemoryTab } from './memory.ts';
import type { ClientModule, UiKit } from './modules.ts';
import { lang, type Key } from './i18n.ts';
import { routeOf } from './route.ts';

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const newCid = () => b64url(crypto.getRandomValues(new Uint8Array(32))).slice(0, 20); // same ids as main.ts' rand()
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** The memory module plus what main.ts still asks it outside its view (sync, space updates, Settings, routing). */
export interface MemoryModule extends ClientModule {
  /** Entries waiting for my review, per space, from the `subscribed` list (hub: reviewers only). */
  pendingFrom(list: { id: string; memPending?: number }[]): void;
  /** Same for one space (`space.updated`; 0 = no longer a reviewer, or nothing waits). */
  pendingSet(space: string, n: number): void;
  /** Settings › Memory: « Import from repo » (global admin) for the space's attached repos; null without one. */
  importEl(space: string, repos: string[]): HTMLElement | null;
  /** The route changed view kind: notices belong to the page that asked. */
  clearNotices(): void;
  /** Entering from the sidebar: first tab, no filter, no edit, no notice. */
  reset(): void;
  /** The unfolded entry ('' = none): a detail screen for the view transition. */
  detail(): string;
}

/** `openMail`: opens a mail of the Exchanges view (a `mail:` source of an entry). */
const narrow = () => matchMedia('(max-width:700px)').matches; // same breakpoint as style.css

export function memoryModule(k: UiKit, openMail: (space: string, exchange: string, mail: string) => void): MemoryModule {
  const { h, t, tn, render, send, since, withIcon, icon, personName, menuBtn, spaceName, errText } = k;
  // What the hub sent per space (asked again on every entry), tab and filter, decision in flight.
  const M = {
    memPending: new Map<string, number>(),      // memory entries waiting for my review, per space (hub: reviewers only)
    memRun: new Map<string, MemoryRun>(),       // the memory agent's turn per space (banner): running, or its result until closed
    memory: new Map<string, MemoryState>(), memSec: '' as MemorySection | '', memTab: '' as MemoryTab | '', memQ: '', memBusy: '', memErr: '', memNotice: '',
    memTag: '', memTagEdit: '', memTagDraft: '', memTagErr: '', // tag picked as filter; entry whose tags are being edited, typed text, refusal
    memOpen: '', memRare: false, memPane: 'tags' as 'tags' | 'list', memMenu: false, // unfolded entry, rare tags shown, phone screen, « Actions » menu
    memRepo: '', memFailed: [] as { path: string; why: MemoryFileError | SkillFileError; skill?: true }[], // « Import from repo » (admin): repo picked, files refused
    skills: new Map<string, SkillsState>(), // the space's skills (every version), Skills section
  };
  let memoryFor = ''; // space whose list was last asked (asked again when re-entering the view)
  // stickTop lays the header out per width: draw it again when the window crosses the phone breakpoint.
  if (typeof matchMedia === 'function') matchMedia('(max-width:700px)').addEventListener?.('change', () => { if (memoryFor) render(); });
  const MEM_TAB: Record<MemoryTab, Key> = { pending: 'mem_tab_pending', published: 'mem_tab_published', archived: 'mem_tab_archived', rejected: 'mem_tab_rejected' };
  const MEM_REV: Record<MemoryReviewVerdict, Key> = { approve: 'mem_rev_approve', reject: 'mem_rev_reject', human: 'mem_rev_human' };
  const MEM_ACT: Record<MemoryAction, Key> = { approve: 'mem_approve', reject: 'mem_reject', archive: 'mem_archive', restore: 'mem_restore' };
  const MEM_BY: Record<MemoryAction, Key> = { approve: 'mem_by_approve', reject: 'mem_by_reject', archive: 'mem_by_archive', restore: 'mem_by_restore' };
  /** First tab on opening: the default section's (the skills' To review when only skills wait). */
  const firstTab = (space: string, entries: MemoryEntry[]): MemoryTab => defaultSection(entries, M.skills.get(space)?.skills ?? []) === 'skills' ? 'pending' : memDefaultTab(entries);
  function upsertSkillOf(x: SpaceSkill) { const m = M.skills.get(x.space); if (m) m.skills = upsertSkill(m.skills, x); }
  function skillDecide(x: SpaceSkill, action: MemoryAction) {
    const cid = newCid();
    if (!send({ type: 'skill.decide', client_id: cid, space: x.space, id: x.id, version: x.version, action })) return;
    M.memBusy = cid; M.memErr = ''; render();
  }
  function upsertMemory(e: MemoryEntry) { const m = M.memory.get(e.space); if (m) m.entries = upsertEntry(m.entries, e); }
  function upsertVocab(v: MemoryVocab) { const m = M.memory.get(v.space); if (m) m.vocab = newerVocab(m.vocab, v); }
  function memVocab(space: string, version: number, action: 'approve' | 'approve_all' | 'reject' | 'unalias', tag: string) {
    const cid = newCid();
    if (!send({ type: 'memory.vocab', client_id: cid, space, version, action, tag })) return;
    M.memBusy = cid; M.memErr = ''; M.memNotice = ''; render();
  }
  function memPin(e: MemoryEntry, pinned: boolean) {
    const cid = newCid();
    if (!send({ type: 'memory.pin', client_id: cid, space: e.space, id: e.id, version: e.version, pinned })) return;
    M.memBusy = cid; M.memErr = ''; render();
  }
  const MEM_SEC: Record<MemorySection, { key: Key; icon: string }> = { facts: { key: 'mem_part_facts', icon: 'memory' }, rules: { key: 'mem_part_rules', icon: 'shield' }, skills: { key: 'mem_part_skills', icon: 'bot' }, tags: { key: 'mem_part_tags', icon: 'link' } };
  function memDecide(e: MemoryEntry, action: MemoryAction) {
    const cid = newCid();
    if (!send({ type: 'memory.decide', client_id: cid, space: e.space, id: e.id, version: e.version, action })) return;
    M.memBusy = cid; M.memErr = ''; render();
  }

  function memSrc(space: string, x: string): Node | string {
    const m = mailSourceOf(x);
    if (!m) return x;
    if (!k.trusted(space)) return t('mem_src_mail_lead');
    return h('a', { href: routeOf({ kind: 'exchanges', id: space }, null), 'data-k': 'mem-src-mail', onclick: (e: Event) => { e.preventDefault(); openMail(space, m.exchange, m.mail); } }, t('mem_src_mail'));
  }
  // Pinned top: sections, then the status tabs. Desktop: the filter and « Actions » share the tabs' line (four
  // header lines ate a quarter of the screen). Phone: the filter stays below and scrolls away with the list.
  function stickTop(secs: HTMLElement, tabs: HTMLElement | null, bar: HTMLElement | null): HTMLElement[] {
    const stick = (...kids: (HTMLElement | null)[]) => h('div', { class: 'mem-stick', 'data-k': 'mem-stick' }, secs, ...kids);
    if (!tabs || !bar || narrow()) return [stick(tabs), ...(bar ? [bar] : [])];
    return [stick(h('div', { class: 'mem-tabrow' }, tabs, bar))];
  }
  function memoryView(space: string) {
    const m = M.memory.get(space);
    const agentName = m ? cap(m.agent) : '';
    const vol = m ? memoryVolume(m.entries) : null;
    // No gate sentence here: Settings › Memory describes it (the header ran three lines on a phone).
    const head = h('header', { class: 'mx-head' }, menuBtn(), h('div', {}, h('h2', {}, withIcon('memory', t('mem_title', { space: spaceName(space) }), 18)),
      m ? null : h('p', {}, t('ex_loading')),
      vol ? h('p', { class: 'mem-vol', 'data-k': 'mem-vol' }, t('mem_volume', { n: vol.n, words: vol.words.toLocaleString(lang()) })) : null));
    if (!m) return h('section', { class: 'overview memory' }, head);
    // Sections like Radar's types: facts, rules, skills (empty for now); the status tabs then act inside the section.
    const sk = M.skills.get(space), sks = sk?.skills ?? [];
    const sec = M.memSec || defaultSection(m.entries, sks, m.vocab), ents = ofSection(m.entries, sec), sc = sectionCounts(m.entries, sks, m.vocab);
    const secs = h('div', { class: 'rd-types mem-parts', role: 'group', 'aria-label': t('memory'), 'data-k': 'mem-parts' },
      ...MEMORY_SECTIONS.map(s => h('button', { class: sec === s ? 'on' : '', type: 'button', 'aria-pressed': String(sec === s), 'data-k': `mem-part-${s}`,
        title: sc[s].pending ? tn('mem_part_pending', sc[s].pending) : undefined,
        onclick: () => { M.memSec = s; M.memTab = ''; M.memTag = ''; M.memOpen = ''; M.memPane = 'tags'; M.memTagEdit = ''; render(); } },
        icon(MEM_SEC[s].icon, 13), t(MEM_SEC[s].key), h('span', { class: 'n' }, String(sc[s].n)), sc[s].pending ? h('span', { class: 'mem-part-dot', 'aria-hidden': 'true' }) : null)));
    const tab = M.memTab || memDefaultTab(ents), n = memCounts(ents), queued = memQueued(m.entries);
    const tabs = h('div', { class: 'theme mem-tabs', role: 'group', 'aria-label': t(MEM_SEC[sec].key) },
      ...MEMORY_TABS.map(k => h('button', { class: tab === k ? 'on' : '', 'aria-pressed': String(tab === k), 'data-k': `mem-tab-${k}`, 'data-n': k === 'pending' && n[k] ? String(n[k]) : undefined,
        onclick: () => { M.memTab = k; M.memOpen = ''; M.memPane = 'tags'; render(); } }, t(MEM_TAB[k]), h('span', { class: 'n' }, ` · ${n[k]}`))));
    const filter = h('input', { type: 'search', class: 'mem-q', 'data-draft': 'mem-q', placeholder: t('mem_filter'), 'aria-label': t('mem_filter'),
      oninput: (e: Event) => { M.memQ = (e.target as HTMLInputElement).value; M.memPane = 'list'; render(); } }) as HTMLInputElement;
    filter.value = M.memQ;
    const name = (id: string) => id === k.me() ? t('you') : personName(id) ?? t('member_id', { id: id.slice(0, 6) });
    const gateText = (e: MemoryEntry) => e.gate === 'queued' ? t('mem_gate_queued', { agent: agentName }) : e.gate === 'agent' ? t('mem_gate_agent', { agent: cap(e.review?.agent ?? m.agent) })
      : t(`mem_gate_${e.gate}` as Key);
    // Tags: a pill picks (or clears) the filter, like opening one folder; trusted humans edit an entry's tags inline.
    const pick = (tg: string) => { M.memTag = M.memTag === tg ? '' : tg; M.memPane = 'list'; render(); };
    const tagPill = (tg: string, on: boolean, n?: number) => h('button', { class: `mem-tag${on ? ' on' : ''}`, 'aria-pressed': String(on), 'data-tag': tg,
      title: t('mem_tag_pick', { tag: tg }), onclick: () => pick(tg) }, tg, n === undefined ? null : h('span', { class: 'n' }, String(n)));
    const canTag = (e: MemoryEntry) => m.trusted && e.status !== 'rejected';
    const tagSave = (e: MemoryEntry) => {
      const r = parseTags(M.memTagDraft);
      if ('error' in r) { M.memTagErr = r.error === 'bad' ? t('mem_tags_bad', { tag: r.bad }) : t('mem_tags_too_many', { max: MEMORY_TAGS_MAX }); render(); return; }
      const cid = newCid();
      if (!send({ type: 'memory.tags', client_id: cid, space: e.space, id: e.id, version: e.version, tags: r.tags })) return;
      M.memBusy = cid; M.memErr = ''; M.memTagErr = ''; render();
    };
    const tagEditor = (e: MemoryEntry) => {
      const inp = h('input', { class: 'mem-tag-in', 'data-draft': 'mem-tags', 'aria-label': t('mem_tags_edit'), placeholder: t('mem_tags_ph'), autocomplete: 'off', spellcheck: 'false',
        oninput: (ev: Event) => { M.memTagDraft = (ev.target as HTMLInputElement).value; },
        onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); tagSave(e); } else if (ev.key === 'Escape') { M.memTagEdit = ''; M.memTagErr = ''; render(); } } }) as HTMLInputElement;
      inp.value = M.memTagDraft;
      return h('div', { class: 'mem-tags editing' }, inp,
        h('button', { class: 'btn pri mem-tag-save', disabled: !!M.memBusy, onclick: () => tagSave(e) }, t('save')),
        h('button', { class: 'btn mem-tag-cancel', onclick: () => { M.memTagEdit = ''; M.memTagErr = ''; render(); } }, t('cancel')),
        M.memTagErr ? h('div', { class: 'err mem-tag-err' }, M.memTagErr) : null);
    };
    // Parts shared by the full card (To review: everything shown, buttons visible) and the unfolded row (other tabs).
    const chipsOf = (e: MemoryEntry) => {
      const drop = !!e.drop, rewrite = !drop && (e.supersedes?.length === 1 || !!e.replaces?.length);
      const by = e.supersededBy ? m.entries.find(x => x.id === e.supersededBy) : undefined;
      return [
        e.supersedes ? h('span', { class: `chip ${drop ? 'mem-drop' : 'mem-synth'}` }, drop ? t('mem_drop') : rewrite ? t('mem_rewrite') : t('mem_synth', { n: e.supersedes.length }))
          : e.replaces?.length ? h('span', { class: 'chip mem-synth mem-replaces' }, tn('mem_replaces', e.replaces.length)) : null,
        e.supersededBy ? h('span', { class: 'chip mem-superseded' }, t(by?.drop ? 'mem_dropped' : by?.replaces ? 'mem_replaced' : 'mem_superseded')) : null,
        e.pinned && e.status === 'published' ? h('span', { class: 'chip mem-pinned', 'data-k': 'mem-pinned' }, icon('pin', 11), t('mem_pinned')) : null,
        // `own` says nothing the card does not: the author is the memory agent and the origin « memory compaction ».
        e.status === 'pending' && e.gate !== 'own' ? h('span', { class: `chip mem-gate g-${e.gate}` }, gateText(e)) : null].filter((x): x is HTMLElement => !!x);
    };
    const originOf = (e: MemoryEntry) => e.imported ? h('span', { class: 'mem-imp' }, t('mem_imported_by', { who: name(e.imported.by), repo: e.imported.repo, sha: e.imported.sha.slice(0, 7) }))
      : e.supersedes ? h('span', {}, t('mem_synth_by'))
      : h('a', { href: routeOf({ kind: 'space', id: e.space }, e.thread) }, k.threadTitle(e.thread) || t('mem_thread'));
    const tagsOf = (e: MemoryEntry) => M.memTagEdit === e.id ? tagEditor(e) : e.tags?.length || canTag(e) ? h('div', { class: 'mem-tags' },
      ...(e.tags ?? []).map(tg => tagPill(tg, M.memTag === tg)),
      canTag(e) ? h('button', { class: 'mem-tag-edit', disabled: !!M.memBusy, title: t('mem_tags_edit'),
        onclick: () => { M.memTagEdit = e.id; M.memTagDraft = (e.tags ?? []).join(' '); M.memTagErr = ''; render(); document.querySelector<HTMLInputElement>('.memory .mem-tag-in')?.focus(); } }, t('mem_tags_edit')) : null) : null;
    const oldOf = (e: MemoryEntry) => {
      const old = replacedBy(m.entries, e), drop = !!e.drop, rewrite = !drop && (e.supersedes?.length === 1 || !!e.replaces?.length);
      const oldBlock = (label: Key) => h('div', { class: 'mem-old open', 'data-k': 'mem-old' }, h('div', { class: 'label' }, t(label)), ...old.map(x => h('div', { class: 'mem-old-e' }, x.text)));
      return { first: drop ? oldBlock('mem_drop_what') : h('div', { class: 'mem-text' }, e.kind === 'rule' ? h('b', { class: 'mem-ttl' }, titleOf(e)) : null, e.kind === 'rule' ? h('br') : null, e.text),
        why: drop ? h('div', { class: 'mem-why' }, h('span', { class: 'label' }, t('mem_drop_why')), ' ', e.text) : null,
        after: drop || !old.length ? null : rewrite ? oldBlock('mem_rewrite_old') : h('details', { class: 'mem-old', 'data-k': 'mem-old' }, h('summary', {}, t('mem_synth_show', { n: old.length })),
          ...old.map(x => h('div', { class: 'mem-old-e' }, x.text))) };
    };
    const reviewOf = (e: MemoryEntry) => e.review ? h('div', { class: 'mem-dec mem-rev' }, t(MEM_REV[e.review.verdict], { agent: cap(e.review.agent) }), ' : ', h('i', {}, e.review.why)) : null;
    const decidedOf = (e: MemoryEntry) => e.decided ? h('span', { class: 'mem-dec' }, t(MEM_BY[e.decided.action], { who: name(e.decided.by) }), ' · ', since(e.decided.at)) : null;
    // A lead pins a published rule (joined whole to every turn) or unpins it; over the budget the button says why.
    const pinOf = (e: MemoryEntry) => { const pa = pinAction(m.entries, e, m.trusted); return pa ? h('button', { class: `btn${pa.pin ? ' pri' : ''}`, disabled: !!M.memBusy || pa.full, 'data-k': pa.pin ? 'mem-pin' : 'mem-unpin',
      title: pa.full ? t('mem_pin_full', { max: pinUsage(m.entries).max.toLocaleString(lang()) }) : t(pa.pin ? 'mem_pin_hint' : 'mem_unpin_hint'), onclick: () => memPin(e, pa.pin) }, icon('pin', 13), t(pa.pin ? 'mem_pin' : 'mem_unpin')) : null; };
    const actsOf = (e: MemoryEntry) => [pinOf(e), ...actionsOf(e, m.review, m.trusted).map(a => h('button', { class: `btn ${a === 'approve' || a === 'restore' ? 'pri' : ''}`, disabled: !!M.memBusy,
      'data-k': `mem-${a}`, onclick: () => memDecide(e, a) }, t((e.supersedes || e.replaces) && a === 'approve' ? (e.drop ? 'mem_approve_drop' : 'mem_approve_synth') : MEM_ACT[a])))].filter((x): x is HTMLElement => !!x);
    const when = (at: number) => h('span', { class: 'mem-date', title: new Date(at).toLocaleString(lang()) }, since(at));
    // To review: every entry waits for a decision, so all of it shows, buttons visible.
    const card = (e: MemoryEntry) => {
      const o = oldOf(e), acts = actsOf(e);
      return h('article', { class: `mem ${e.status}${e.drop ? ' drop' : ''}`, 'data-k': `mem-${e.id}` },
        o.first, o.why,
        h('div', { class: 'mem-meta' }, ...chipsOf(e), h('span', {}, cap(e.author)), h('span', { class: 'mem-sep' }, '·'), originOf(e), h('span', { class: 'mem-sep' }, '·'), when(e.at)),
        h('div', { class: 'mem-src' }, h('span', { class: 'label' }, t('mem_sources')), ' ', ...e.sources.flatMap((x, i) => i ? [' · ', memSrc(e.space, x)] : [memSrc(e.space, x)])),
        tagsOf(e), o.after, reviewOf(e),
        e.decided ? h('div', { class: 'mem-dec' }, t(MEM_BY[e.decided.action], { who: name(e.decided.by) }), ' · ', since(e.decided.at)) : null,
        acts.length ? h('div', { class: 'mem-acts' }, ...acts) : null);
    };
    // Other tabs: a compact row (text on 2 lines, tags and author in small type, date at the right); a click unfolds
    // it into a card with everything and its action in the footer. One unfolded at a time.
    const row = (e: MemoryEntry) => h('article', { class: `mem row ${e.status}`, 'data-k': `mem-${e.id}` },
      h('button', { class: 'mem-row', type: 'button', 'aria-expanded': 'false', onclick: () => { M.memOpen = e.id; M.memTagEdit = ''; render(); } },
        h('span', { class: 'mem-text' }, e.kind === 'rule' && !e.drop ? h('b', { class: 'mem-ttl' }, titleOf(e), ' ') : null, e.drop ? t('mem_drop_why') + ' ' + e.text : e.text), when(e.at),
        h('span', { class: 'mem-line' }, ...chipsOf(e), ...(e.tags ?? []).map(tg => h('span', { class: 'mem-ht' }, `#${tg}`)), h('span', {}, `· ${cap(e.author)}`))));
    const unfolded = (e: MemoryEntry) => {
      const o = oldOf(e), chips = chipsOf(e);
      return h('article', { class: `mem open ${e.status}${e.drop ? ' drop' : ''}`, 'data-k': `mem-${e.id}` },
        h('div', { class: 'mem-top' }, when(e.at), h('button', { class: 'mem-fold', type: 'button', 'aria-expanded': 'true', 'data-k': 'mem-fold', onclick: () => { M.memOpen = ''; M.memTagEdit = ''; render(); } }, '▲ ', t('mem_fold'))),
        o.first, o.why,
        chips.length ? h('div', { class: 'mem-meta' }, ...chips) : null,
        e.sources.length ? h('div', { class: 'mem-src' }, ...e.sources.map(x => h('code', { class: 'mem-sc' }, memSrc(e.space, x)))) : null,
        tagsOf(e), o.after, reviewOf(e),
        h('div', { class: 'mem-foot' }, h('span', { class: 'mem-av', 'aria-hidden': 'true' }, cap(e.author).slice(0, 1)), h('span', {}, cap(e.author)), h('span', { class: 'mem-sep' }, '·'), originOf(e),
          decidedOf(e) ? h('span', { class: 'mem-sep' }, '·') : null, decidedOf(e), h('span', { class: 'sp' }), ...actsOf(e)));
    };
    // Actions only (the thresholds, the mode and the import live in the space settings): « Review now », « Compact », « Tag entries ».
    const block = compactBlock(m.entries), untagged = untaggedCount(m.entries);
    const acts = m.trusted ? [
      agentReviews(m.mode) ? h('button', { class: 'btn', 'data-k': 'mem-wake', disabled: !!M.memBusy || !queued, onclick: () => memWake(space, 'memory.wake') }, t('mem_wake', { n: queued })) : null,
      h('button', { class: 'btn', 'data-k': 'mem-compact', disabled: !!M.memBusy || !!block, title: block ? t('mem_compact_nothing') : t('mem_compact_hint', { agent: agentName }),
        onclick: () => memWake(space, 'memory.compact') }, t('mem_compact')),
      // « Deep clean »: a one-off stricter sweep of the whole memory, applied at once in agentAuto (restorable).
      h('button', { class: 'btn', 'data-k': 'mem-deep', disabled: !!M.memBusy || !!block, title: block ? t('mem_compact_nothing') : t('mem_deep_hint', { agent: agentName }),
        onclick: () => { if (confirm(t('mem_deep_confirm', { agent: agentName }))) memWake(space, 'memory.compact', true); } }, t('mem_deep')),
      h('button', { class: 'btn', 'data-k': 'mem-autotag', disabled: !!M.memBusy || !untagged, title: untagged ? t('mem_autotag_hint', { agent: agentName, n: untagged }) : t('mem_tag_nothing'),
        onclick: () => memWake(space, 'memory.autotag') }, t('mem_autotag'))] : [];
    // « Compact », « Tag entries » and « Review now » are occasional: one « Actions » menu instead of three buttons.
    const menu = acts.length ? h('div', { class: 'mem-menu' },
      h('button', { class: 'btn', type: 'button', 'data-k': 'mem-actions', 'aria-haspopup': 'menu', 'aria-expanded': String(M.memMenu), onclick: () => { M.memMenu = !M.memMenu; render(); } }, t('mem_actions'), ' ▾'),
      M.memMenu ? h('div', { class: 'mem-pop', role: 'menu' }, ...acts) : null) : null;
    const list = memShown(ents, tab, M.memQ, M.memTag);
    const col = tagColumn(ents, tab, M.memTag);
    // Tags as a column of folders (desktop) or as the first screen (phone, CSS): picking one opens its list.
    const tocItem = (tg: string, n: number) => h('button', { class: `mem-ti${M.memTag === tg ? ' on' : ''}`, type: 'button', 'aria-pressed': String(M.memTag === tg), 'data-tag': tg,
      onclick: () => { M.memTag = tg; M.memOpen = ''; M.memPane = 'list'; render(); } }, h('span', { class: 'l' }, tg || t('mem_tags_all')), h('span', { class: 'n' }, String(n)), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
    const toc = h('nav', { class: 'mem-toc', 'aria-label': t('mem_tags'), 'data-k': 'mem-toc' }, tocItem('', col.all), ...col.main.map(x => tocItem(x.tag, x.n)),
      col.rare.length ? h('button', { class: 'mem-rare', type: 'button', 'aria-expanded': String(M.memRare), 'data-k': 'mem-rare', onclick: () => { M.memRare = !M.memRare; render(); } },
        `${M.memRare ? '−' : '+'} ${tn('mem_rare', col.rare.length)}`) : null,
      ...(M.memRare ? col.rare.map(x => tocItem(x.tag, x.n)) : []));
    // To review: everything visible, no sections; elsewhere decisions first inside a tag, rows unfold one at a time.
    const pending = tab === 'pending';
    // Rules › Published: what every turn carries (the pinned rules whole, within the budget; the others by title).
    const pu = pinUsage(m.entries);
    const pinsNote = sec === 'rules' && tab === 'published' ? h('div', { class: `mem-pins${pu.used > pu.max * 0.9 ? ' full' : ''}`, 'data-k': 'mem-pins' }, icon('pin', 13),
      h('span', {}, tn('mem_pins', pu.n, { used: pu.used.toLocaleString(lang()), max: pu.max.toLocaleString(lang()) }))) : null;
    const body = list.length ? memSections(list, pending ? '' : M.memTag).flatMap(sec => [
      sec.key ? h('div', { class: 'mem-sec', 'data-k': `mem-sec-${sec.key}` }, t(sec.key === 'decisions' ? 'mem_sec_decisions' : 'mem_sec_rest', { n: sec.entries.length })) : null,
      ...sec.entries.map(e => pending ? card(e) : M.memOpen === e.id ? unfolded(e) : row(e))]) : [h('div', { class: 'mx-empty' }, t('mem_none'))];
    // Phone, second screen: « ‹ » back to the tags, the tag's name and count (CSS hides it on desktop and in To review).
    const lhead = pending ? null : h('div', { class: 'mem-lhead' },
      h('button', { class: 'btn ic', type: 'button', 'data-k': 'mem-back', title: t('mem_back'), 'aria-label': t('mem_back'), onclick: () => { M.memPane = 'tags'; M.memOpen = ''; render(); } }, '‹'),
      h('b', {}, M.memTag || t('mem_tags_all')), h('span', { class: 'n' }, tn('mem_n', list.length)));
    if (sec === 'skills') return skillsView(space, head, secs, name, when, agentName);
    if (sec === 'tags') return tagsView(space, m, head, secs);
    return h('section', { class: `overview memory ${pending || M.memPane === 'list' ? 'pane-list' : 'pane-tags'}${pending ? ' tab-pending' : ''}` }, head,
      // Sections + status tabs stay pinned on top while the list scrolls; the filter and « Actions » scroll with it.
      h('div', { class: 'scroll' }, ...stickTop(secs, tabs, h('div', { class: 'mem-bar' }, filter, h('span', { class: 'sp' }), menu)),
        runEl(space, agentName),
        M.memNotice ? h('div', { class: 'mem-notice', 'data-k': 'mem-notice' }, M.memNotice) : null,
        M.memErr ? h('div', { class: 'err' }, M.memErr) : null,
        h('div', { class: 'mem-lay' }, toc,
          h('div', { class: 'mem-list' }, lhead, pinsNote, ...body, h('p', { class: 'mx-note' }, t(sec === 'rules' ? 'mem_note_rules' : 'mem_note'))))));
  }
  // Tags section: the memory's vocabulary, one line per tag with its published
  // entry count and the aliases that lead to it (a merged-away tag kept as an alias), × removes one; the waiting merges
  // (compaction) on top, approved by a trusted human. Merging and resolving aliases stay the hub's (memory.vocab).
  function tagsView(space: string, m: MemoryState, head: HTMLElement, secs: HTMLElement) {
    const vv = m.vocab?.version ?? 0, gs = tagGroups(m.entries, m.vocab, M.memQ), nAl = Object.keys(m.vocab?.aliases ?? {}).length;
    const merges = vocabRows(m.entries, m.vocab);
    const filter = h('input', { type: 'search', class: 'mem-q', 'data-draft': 'mem-q', placeholder: t('mem_tags_filter'), 'aria-label': t('mem_tags_filter'),
      oninput: (e: Event) => { M.memQ = (e.target as HTMLInputElement).value; render(); } }) as HTMLInputElement;
    filter.value = M.memQ;
    const mergesEl = merges.length ? h('div', { class: 'mem-merges', 'data-k': 'mem-merges' }, h('div', { class: 'label' }, t('mem_merges', { n: merges.length }),
        // the compaction's revised list, applied in one go (each row still approves alone)
        m.trusted && merges.length > 1 ? h('button', { class: 'btn pri mem-merge-all', 'data-k': 'mem-merge-all', disabled: !!M.memBusy,
          onclick: () => memVocab(space, vv, 'approve_all', '') }, t('mem_merge_all')) : null),
      ...merges.map(x => h('div', { class: 'mem-merge', 'data-k': `mem-merge-${x.from}` },
        h('span', { class: 'mem-tag' }, x.from), ' → ', h('span', { class: 'mem-tag' }, x.to), h('span', { class: 'n' }, t(x.n === 1 ? 'mem_merge_1' : 'mem_merge_n', { n: x.n })),
        m.trusted ? h('span', { class: 'mem-acts' },
          h('button', { class: 'btn pri', 'data-k': 'mem-merge-ok', disabled: !!M.memBusy, onclick: () => memVocab(space, vv, 'approve', x.from) }, t('mem_merge_ok')),
          h('button', { class: 'btn', 'data-k': 'mem-merge-no', disabled: !!M.memBusy, onclick: () => memVocab(space, vv, 'reject', x.from) }, t('mem_reject'))) : null))) : null;
    const unalias = (a: string) => m.trusted ? h('button', { class: 'mt-x', type: 'button', 'data-k': `mem-unalias-${a}`, disabled: !!M.memBusy,
      title: t('mem_unalias_tip', { alias: a }), 'aria-label': t('mem_unalias_tip', { alias: a }), onclick: () => memVocab(space, vv, 'unalias', a) }, icon('x', 12)) : null;
    const groups = gs.length ? h('div', { class: 'mt-groups', 'data-k': 'mem-tag-groups' }, ...gs.map(g => h('div', { class: 'mt-g', 'data-tag': g.tag },
      h('div', { class: 'mt-h' }, h('span', { class: 'mem-tag' }, g.tag), h('span', { class: 'n' }, tn('mem_n', g.n))),
      h('div', { class: 'mt-al' }, ...(g.aliases.length ? g.aliases.map(a => h('span', { class: 'mt-a', 'data-k': `mem-alias-${a}` }, a, unalias(a)))
        : [h('span', { class: 'mt-none' }, t('mem_tags_noalias'))]))))) : h('div', { class: 'mx-empty' }, t('mem_none'));
    return h('section', { class: 'overview memory pane-list mem-tags-sec' }, head,
      h('div', { class: 'scroll' }, h('div', { class: 'mem-stick', 'data-k': 'mem-stick' }, secs),
        h('div', { class: 'mem-bar' }, filter, h('span', { class: 'mt-sum' }, tn('mem_tags_sum', gs.length, { aliases: nAl }))),
        M.memNotice ? h('div', { class: 'mem-notice', 'data-k': 'mem-notice' }, M.memNotice) : null,
        M.memErr ? h('div', { class: 'err' }, M.memErr) : null,
        mergesEl, groups, h('p', { class: 'mx-note' }, t('mem_aliases_note'))));
  }
  // Skills section: the space's procedures (protocol/skills.ts), same tabs as the memory. To review shows each proposal
  // whole (text folded, an update's changes against the published version); elsewhere a row unfolds. Plain text only,
  // never rendered as Markdown (agent- or repo-written data).
  function skillsView(space: string, head: HTMLElement, secs: HTMLElement, name: (id: string) => string, when: (at: number) => HTMLElement, agentName: string) {
    const sk = M.skills.get(space);
    const shell = (...body: (Node | null)[]) => h('section', { class: 'overview memory pane-list tab-pending mem-skills-sec' }, head,
      h('div', { class: 'scroll' }, ...stickTop(secs, body[0] as HTMLElement | null, body[1] as HTMLElement | null), ...body.slice(2)));
    if (!sk) return shell(null, h('p', { class: 'mx-note' }, t('ex_loading')));
    if (!sk.skills.length) return shell(null, runEl(space, agentName),
      M.memNotice ? h('div', { class: 'mem-notice', 'data-k': 'mem-notice' }, M.memNotice) : null,
      h('div', { class: 'mem-none mem-skills', 'data-k': 'mem-skills' }, icon('bot', 26), h('h3', {}, t('mem_skills_title')), h('p', {}, t('mem_skills_none'))));
    const all = sk.skills, n = memCounts(all as unknown as MemoryEntry[]);
    const tab = M.memTab || memDefaultTab(all as unknown as MemoryEntry[]);
    const tabs = h('div', { class: 'theme mem-tabs', role: 'group', 'aria-label': t('mem_part_skills') },
      ...MEMORY_TABS.map(k => h('button', { class: tab === k ? 'on' : '', 'aria-pressed': String(tab === k), 'data-k': `mem-tab-${k}`, 'data-n': k === 'pending' && n[k] ? String(n[k]) : undefined,
        onclick: () => { M.memTab = k; M.memOpen = ''; render(); } }, t(MEM_TAB[k]), h('span', { class: 'n' }, ` · ${n[k]}`))));
    const filter = h('input', { type: 'search', class: 'mem-q', 'data-draft': 'mem-q', placeholder: t('mem_filter'), 'aria-label': t('mem_filter'),
      oninput: (e: Event) => { M.memQ = (e.target as HTMLInputElement).value; render(); } }) as HTMLInputElement;
    filter.value = M.memQ;
    const pending = tab === 'pending';
    const origin = (x: SpaceSkill) => x.imported ? h('span', { class: 'mem-imp' }, t('mem_imported_by', { who: name(x.imported.by), repo: x.imported.repo, sha: x.imported.sha.slice(0, 7) }))
      : h('span', {}, cap(x.author), ' · ', h('a', { href: routeOf({ kind: 'space', id: x.space }, x.thread) }, k.threadTitle(x.thread) || t('mem_thread')));
    const acts = (x: SpaceSkill) => skillActionsOf(all, x, sk.review, sk.trusted).map(a => h('button', { class: `btn ${a === 'approve' || a === 'restore' ? 'pri' : ''}`, disabled: !!M.memBusy,
      'data-k': `mem-${a}`, onclick: () => skillDecide(x, a) }, t(a === 'approve' && skillReplaced(all, x) ? 'mem_approve_synth' : MEM_ACT[a])));
    const chips = (x: SpaceSkill) => {
      const old = skillReplaced(all, x), by = x.supersededBy ? all.find(y => y.id === x.supersededBy) : undefined;
      return [old && x.status === 'pending' ? h('span', { class: 'chip mem-synth', 'data-k': 'sk-update' }, t('sk_update', { v: String(old.version) })) : null,
        x.status === 'pending' && x.gate === 'queued' ? h('span', { class: 'chip', 'data-k': 'sk-queued' }, t('mem_gate_queued', { agent: agentName })) : null,
        by ? h('span', { class: 'chip mem-superseded' }, t('sk_superseded')) : null].filter((c): c is HTMLElement => !!c);
    };
    const textOf = (x: SpaceSkill) => {
      const old = skillReplaced(all, x), ch = old && x.status === 'pending' ? skillChanges(old.text, x.text) : null;
      return [ch ? h('details', { class: 'mem-old sk-diff', 'data-k': 'sk-diff', open: pending ? true : undefined }, h('summary', {}, t('sk_changes', { added: ch.added, removed: ch.removed })),
          h('pre', { class: 'sk-text' }, ...ch.lines.filter(l => l.op !== '=').map(l => h('span', { class: l.op === '+' ? 'add' : 'del' }, `${l.op} ${l.text}\n`)))) : null,
        h('details', { class: 'mem-old sk-body', 'data-k': 'sk-text' }, h('summary', {}, t('sk_text', { n: x.text.length.toLocaleString(lang()) })), h('pre', { class: 'sk-text' }, x.text))];
    };
    const head2 = (x: SpaceSkill) => h('div', { class: 'mem-text' }, h('b', { class: 'mem-ttl sk-name' }, x.name), h('br'), x.description);
    const card = (x: SpaceSkill, open: boolean) => {
      const a = acts(x);
      return h('article', { class: `mem ${open ? 'open ' : ''}${x.status}`, 'data-k': `sk-${x.id}` },
        open ? h('div', { class: 'mem-top' }, when(x.at), h('button', { class: 'mem-fold', type: 'button', 'aria-expanded': 'true', 'data-k': 'mem-fold', onclick: () => { M.memOpen = ''; render(); } }, '▲ ', t('mem_fold'))) : null,
        head2(x),
        h('div', { class: 'mem-meta' }, ...chips(x), origin(x), open ? null : h('span', { class: 'mem-sep' }, '·'), open ? null : when(x.at)),
        h('div', { class: 'mem-src' }, h('span', { class: 'label' }, t('mem_sources')), ' ', x.sources.join(' · ')),
        x.tags?.length ? h('div', { class: 'mem-tags' }, ...x.tags.map(tg => h('span', { class: 'mem-ht' }, `#${tg}`))) : null,
        ...textOf(x),
        x.review ? h('div', { class: 'mem-dec mem-rev', 'data-k': 'sk-review' }, t(MEM_REV[x.review.verdict], { agent: cap(x.review.agent) }), ' : ', h('i', {}, x.review.why)) : null,
        x.decided ? h('div', { class: 'mem-dec' }, t(MEM_BY[x.decided.action], { who: name(x.decided.by) }), ' · ', since(x.decided.at)) : null,
        a.length ? h('div', { class: 'mem-acts' }, ...a) : null);
    };
    const row = (x: SpaceSkill) => h('article', { class: `mem row ${x.status}`, 'data-k': `sk-${x.id}` },
      h('button', { class: 'mem-row', type: 'button', 'aria-expanded': 'false', onclick: () => { M.memOpen = x.id; render(); } },
        h('span', { class: 'mem-text' }, h('b', { class: 'mem-ttl sk-name' }, x.name, ' '), x.description), when(x.at),
        h('span', { class: 'mem-line' }, ...chips(x), ...(x.tags ?? []).map(tg => h('span', { class: 'mem-ht' }, `#${tg}`)), h('span', {}, `· ${x.imported ? t('sk_imported') : cap(x.author)}`))));
    const list = skillsShown(all, tab, M.memQ);
    const body = list.length ? list.map(x => pending ? card(x, false) : M.memOpen === x.id ? card(x, true) : row(x)) : [h('div', { class: 'mx-empty' }, t('mem_none'))];
    return shell(tabs, h('div', { class: 'mem-bar' }, filter), runEl(space, agentName),
      M.memNotice ? h('div', { class: 'mem-notice', 'data-k': 'mem-notice' }, M.memNotice) : null,
      M.memErr ? h('div', { class: 'err' }, M.memErr) : null,
      h('div', { class: 'mem-lay' }, h('div', { class: 'mem-list', 'data-k': 'sk-list' }, ...body, h('p', { class: 'mx-note' }, t('mem_note_skills')))));
  }
  // The memory agent's turn: « Gideon compacts the memory… » with a spinner while it runs, then its result (closable).
  function runEl(space: string, agent: string): HTMLElement | null {
    const run = M.memRun.get(space), b = runBanner(run, Date.now());
    if (!run || !b) return null;
    const close = () => { M.memRun.delete(space); render(); };
    return h('div', { class: `mem-run${b.busy ? ' busy' : ''}`, role: 'status', 'data-k': 'mem-run', 'data-what': run.what },
      b.busy ? h('span', { class: 'mem-run-spin', 'aria-hidden': 'true' }) : null,
      h('span', { class: 't' }, b.busy ? t(b.key, { agent }) : 'n' in b ? tn(b.key, b.n) : t(b.key)),
      b.busy ? h('span', { class: 'since' }, since(run.since)) : null,
      h('span', { class: 'sp' }),
      !b.busy && b.pending ? h('button', { class: 'btn', type: 'button', 'data-k': 'mem-run-see', onclick: () => { M.memTab = 'pending'; M.memOpen = ''; close(); } }, t('mem_run_see')) : null,
      b.busy ? null : h('button', { class: 'btn ic', type: 'button', 'data-k': 'mem-run-close', title: t('mem_run_close'), 'aria-label': t('mem_run_close'), onclick: close }, '×'));
  }
  function memImport(space: string, repo: string) {
    if (!confirm(t('mem_import_confirm', { repo }))) return;
    const cid = newCid();
    if (!send({ type: 'memory.import', client_id: cid, space, repo })) return;
    M.memBusy = cid; M.memErr = ''; M.memNotice = t('mem_import_running', { repo }); M.memFailed = []; render();
  }
  function onMemImported(f: Extract<HubFrame, { type: 'memory.imported' }>) {
    const n = importNotice(f), sn = skillsImportNotice(f.skills);
    M.memFailed = [...f.failed, ...(f.skills?.failed ?? []).map(x => ({ ...x, skill: true as const }))];
    M.memNotice = '';
    if (n.kind === 'done') M.memNotice = t('mem_imported', { repo: n.repo, sha: n.sha, added: n.added, existing: n.existing, failed: n.failed });
    else if (n.kind === 'full') M.memErr = t('mem_import_full', { live: n.live, wanted: n.wanted, max: MEMORY_LIVE_MAX });
    else M.memErr = n.code === 'too_many' ? t('mem_import_too_many') : errText(n.code);
    // The skills of the same click: proposed for review in the Skills tab, never published.
    const skLine = !sn ? '' : sn.kind === 'done' ? t('sk_imported_n', { added: sn.added, existing: sn.existing, failed: sn.failed })
      : sn.kind === 'full' ? t('sk_import_full', { live: sn.live, wanted: sn.wanted, max: SKILL_LIVE_MAX }) : sn.code === 'too_many' ? t('sk_import_too_many') : errText(sn.code);
    if (skLine) { if (sn!.kind === 'done') M.memNotice = [M.memNotice, skLine].filter(Boolean).join(' '); else M.memErr = [M.memErr, skLine].filter(Boolean).join(' '); }
  }
  function memWake(space: string, type: 'memory.wake' | 'memory.compact' | 'memory.autotag', deep = false) {
    const cid = newCid();
    M.memMenu = false;
    if (!send({ type, client_id: cid, space, ...(deep ? { deep: true } : {}) })) { render(); return; }
    M.memBusy = cid; M.memErr = ''; M.memNotice = ''; render();
  }
  document.addEventListener('click', (e) => { if (M.memMenu && !(e.target as Element).closest?.('.mem-menu')) { M.memMenu = false; render(); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && M.memMenu) { M.memMenu = false; render(); } });
  // Settings › Memory, « Import from repo » (global admin, the page's audience): the memory files of an attached repo, published at once.
  function importEl(space: string, repos: string[]): HTMLElement | null {
    const repo = repos.includes(M.memRepo) ? M.memRepo : repos[0] ?? '';
    return repo ? h('div', { class: 'sp-field mem-import' }, h('label', { class: 'label' }, t('mem_import')),
      h('div', { class: 'mem-batch' },
        repos.length > 1 ? (() => { const sel = h('select', { 'data-k': 'mem-import-repo', 'aria-label': t('mem_import_repo'), onchange: (e: Event) => { M.memRepo = (e.target as HTMLSelectElement).value; render(); } },
          ...repos.map(r => h('option', { value: r }, r))) as HTMLSelectElement; sel.value = repo; return sel })() : h('span', {}, repo),
        h('button', { class: 'btn', type: 'button', 'data-k': 'mem-import', disabled: !!M.memBusy, onclick: () => memImport(space, repo) }, t('mem_import'))),
      h('div', { class: 'sp-hint' }, t('mem_import_hint')),
      M.memNotice ? h('div', { class: 'mem-notice', 'data-k': 'mem-notice' }, M.memNotice) : null,
      M.memErr ? h('div', { class: 'err' }, M.memErr) : null,
      M.memFailed.length ? h('ul', { class: 'mem-notice mem-failed', 'data-k': 'mem-failed' },
        ...M.memFailed.map(x => h('li', {}, h('code', {}, x.path), ' : ', t(`${x.skill ? 'sk' : 'mem'}_why_${x.why}` as Key)))) : null) : null;
  }
  return {
    view: 'memory', icon: 'memory', label: 'memory',
    badge: space => M.memPending.get(space),
    synced: () => {},
    // Listed by the hub on every entry, then kept up to date by `memory.updated` (never polled).
    el: space => { if (memoryFor !== space && k.post({ type: 'memory.list', space })) { memoryFor = space; k.post({ type: 'skill.list', space }); } return memoryView(space); },
    leave: () => { memoryFor = ''; },
    frame: (f: HubFrame) => {
      if (f.type === 'memory') {
        M.memory.set(f.space, { mode: f.mode, entries: f.entries, review: f.review, trusted: f.trusted, agent: f.agent, vocab: f.vocab }); if (!M.memTab && !f.more) M.memTab = firstTab(f.space, f.entries);
        // A run the hub no longer sees running ended unseen (no result to show); a result already shown stays until closed.
        const cur = M.memRun.get(f.space);
        if (f.run) M.memRun.set(f.space, newerRun(cur, f.run)); else if (cur && !cur.ended) M.memRun.delete(f.space);
      }
      else if (f.type === 'event' && f.event === 'memory.run') M.memRun.set(f.data.space, newerRun(M.memRun.get(f.data.space), f.data.run));
      else if (f.type === 'memory.entries') { // the next chunk of the list (hub: memoryChunks), appended in order
        const m = M.memory.get(f.space); if (m) { m.entries = m.entries.concat(f.entries); if (!M.memTab && !f.more) M.memTab = firstTab(f.space, m.entries); } }
      else if (f.type === 'memory.vocabulary') { if (f.client_id === M.memBusy) { M.memBusy = ''; M.memErr = ''; M.memNotice = f.retagged ? t(f.retagged === 1 ? 'mem_merged_1' : 'mem_merged', { n: f.retagged }) : ''; } upsertVocab(f.vocab); }
      else if (f.type === 'memory.woken') { if (f.client_id === M.memBusy) M.memBusy = ''; const key = wokenKey(f.what, f.result); M.memNotice = key ? t(key as Key) : ''; }
      else if (f.type === 'memory.imported') { if (f.client_id === M.memBusy) { M.memBusy = ''; onMemImported(f); } }
      else if (f.type === 'memory.entry') { if (f.client_id === M.memBusy) { M.memBusy = ''; M.memErr = ''; M.memTagEdit = ''; } upsertMemory(f.entry); }
      else if (f.type === 'skills') {
        M.skills.set(f.space, { skills: f.skills, review: f.review, trusted: f.trusted });
        // the view opens on Skills when only skills wait: its first tab is then To review, whatever the memory set
        const m = M.memory.get(f.space); if (m && !M.memSec && !f.more && defaultSection(m.entries, f.skills) === 'skills') M.memTab = 'pending';
      }
      else if (f.type === 'skills.entries') { const m = M.skills.get(f.space); if (m) m.skills = m.skills.concat(f.skills); }
      else if (f.type === 'skill.entry') { if (f.client_id === M.memBusy) { M.memBusy = ''; M.memErr = ''; } upsertSkillOf(f.skill); }
      else if (f.type === 'event' && f.event === 'skill.updated') upsertSkillOf(f.data);
      else if (f.type === 'error' && f.ref && f.ref === M.memBusy) { M.memBusy = ''; M.memErr = errText(f.code); }
      else if (f.type === 'event' && f.event === 'memory.updated') upsertMemory(f.data);
      else if (f.type === 'event' && f.event === 'memory.pending') M.memPending.set(f.data.space, f.data.n);
      else if (f.type === 'event' && f.event === 'memory.vocab.updated') upsertVocab(f.data);
      else return false;
      return true;
    },
    pendingFrom: list => { M.memPending = new Map(list.filter(s => s.memPending).map(s => [s.id, s.memPending!])); },
    pendingSet: (space, n) => { M.memPending.set(space, n); },
    importEl,
    clearNotices: () => { M.memNotice = ''; M.memErr = ''; M.memFailed = []; },
    reset: () => { M.memSec = ''; M.memTab = ''; M.memQ = ''; M.memTag = ''; M.memTagEdit = ''; M.memErr = ''; M.memNotice = ''; M.memFailed = []; },
    detail: () => M.memOpen,
  };
}
