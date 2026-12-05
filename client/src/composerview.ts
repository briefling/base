// Composer of a conversation: the @ autocompletion, the attachments (direct upload to S3, the audio recorder of
// client/src/recorder.ts), the files of a message, the drafts, Enter to send, and the edit of one's last message.
// Their own file since the modules refactor: main.ts keeps the socket, `render()` and the conversation views, which
// build their composer from what this returns. Built once at load, at the places the blocks had in main.ts, so the
// window listeners keep their order.
import type { FileRef, HubFrame, Message, Person, PublicThread } from '../../protocol/frames.ts';
import { INLINE_IMAGE_MIME, INLINE_VIDEO_MIME, maxFileBytes } from '../../protocol/frames.ts';
import { canTalk, type Presence } from '../../protocol/presence.ts';
import { isAudio, baseMime, fmtDur, LIVE_BARS } from './audio.ts';
import { afterStop, editOf, isEditKey, onUp, saveAction, type Editing } from './edit.ts';
import { hasKey, lang } from './i18n.ts';
import { on, cur } from './patch.ts';
import { voiceAction, voiceAgent } from './preview.ts';
import { bump, mentionedIds, parseRecent, rankPeople, recentKey } from './recent.ts';
import { ALL, offersAll } from '../../protocol/everyone.ts';
import { recorder } from './recorder.ts';
import { opensViewer } from './viewer.ts';
import { STRIP_MIN } from './imagestrip.ts';
import { insertAt, isLongPaste, pasteName, previewOf, PREVIEW_MAX_BYTES } from './paste.ts';
import { typersOf, typingFrame, typingWho, type Typing } from './typing.ts';
import { sentVoice } from './voicemode.ts';
import type { UiKit } from './modules.ts';

/** The part of main.ts' app state the autocompletion and the attachments read or write. */
export interface AttachShared { me: string; err: string; people: Map<string, Person[]>; trusted: Set<string> }
export interface AttachDeps {
  rand(): string;
  avatarClass(a: Message['author']): string;
  face(src: string, name: string): Node;
  iconBtn(name: string, text: string, onclick: (e: Event) => void, extra?: Record<string, any>): HTMLElement;
  dlButton(f: FileRef): HTMLElement;
  videoEl(f: FileRef): HTMLElement;
  audioEl(f: FileRef): HTMLElement;
  openViewer(thread: string, fid: string): void;
  /** Re-sticks a tracked scroller that was at the bottom before a late growth; false if the scroller is not tracked. */
  keepAtEnd(el: Element): boolean;
  /** Voice mode (client/src/voicemodeview.ts): the mic tap stops a reading (`play` false), the tap that sends the
   *  note unlocks the audio outputs (the reply read aloud); the note may turn the mode on. */
  unlock(play?: boolean): void;
}

export function attachmentsModule(k: UiKit, S: AttachShared, d: AttachDeps) {
  const { h, icon, t, render, send } = k;
  const { rand, avatarClass, face, iconBtn, dlButton, videoEl, audioEl, openViewer } = d;
  // @ autocompletion: humans and agents of the space, last mentioned first (client/src/recent.ts, per device).
  const recentOf = (space: string) => { try { return parseRecent(localStorage.getItem(recentKey(space))); } catch { return []; } };
  /** Called on send (not on pick): the people mentioned in the sent text move to the head of the space's list. */
  function noteMentions(space: string, text: string) {
    const ids = mentionedIds(text, (S.people.get(space) ?? []).filter(p => !p.gone));
    if (ids.length) try { localStorage.setItem(recentKey(space), JSON.stringify(bump(recentOf(space), ids))); } catch { /* storage full or off */ }
  }
  const MENTION_RE = /(^|\s)@([\p{L}\p{N}_-]*)$/u;
  let suggest: { space: string; idx: number } | null = null;
  function attachMentions(ta: HTMLTextAreaElement, space: string, box: HTMLElement) {
    // Handlers run against the live textarea and box (patch() keeps the old nodes, see patch.ts).
    const T = () => cur(ta), B = () => cur(box);
    const matches = () => {
      const ta = T();
      const q = MENTION_RE.exec(ta.value.slice(0, ta.selectionStart ?? 0));
      if (!q) return null;
      // « @all » first for a lead (protocol/everyone.ts; the hub decides, this is only the shortcut).
      const all: Person[] = offersAll(q[2], S.trusted.has(space)) ? [{ id: `@${ALL}`, name: ALL, kind: 'human' }] : [];
      const list = [...all, ...rankPeople(S.people.get(space) ?? [], q[2], recentOf(space), S.me)];
      return list.length ? { q: q[2], list } : null;
    };
    const draw = () => {
      const m = matches(), box = B();
      box.replaceChildren();
      if (!m) { suggest = null; box.hidden = true; return; }
      suggest = { space, idx: Math.min(suggest?.idx ?? 0, m.list.length - 1) };
      box.hidden = false;
      m.list.slice(0, 8).forEach((p, i) => box.append(h('div', {
        class: `sug ${i === suggest!.idx ? 'on' : ''}`,
        onmousedown: (e: Event) => { e.preventDefault(); pick(p); },
      }, h('span', { class: `avatar sm ${avatarClass({ kind: p.kind, id: p.id })}`, 'aria-hidden': 'true' }, face(p.avatar ?? '', p.name)),
        h('span', { class: 'sug-name' }, p.name), p.kind === 'agent' ? h('span', { class: 'sug-tag' }, t('sug_agent')) : null,
        p.id === `@${ALL}` ? h('span', { class: 'sug-role' }, t('sug_all')) : null,
        p.role ? h('span', { class: 'sug-role' }, p.role) : null)));
    };
    const pick = (p: Person) => {
      const ta = T(), box = B();
      const caret = ta.selectionStart ?? ta.value.length;
      const before = ta.value.slice(0, caret).replace(/@[\p{L}\p{N}_-]*$/u, `@${p.name} `);
      ta.value = before + ta.value.slice(caret);
      ta.setSelectionRange(before.length, before.length);
      ta.dispatchEvent(new Event('input'));
      suggest = null; box.hidden = true;
    };
    on(ta, 'input', draw);
    on(ta, 'click', draw);
    on(ta, 'blur', () => { B().hidden = true; });
    on(ta, 'keydown', (e: KeyboardEvent) => {
      const box = B(), m = !box.hidden && matches();
      if (!m || !suggest) return;
      const n = Math.min(m.list.length, 8);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); suggest.idx = (suggest.idx + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; draw(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); pick(m.list[suggest.idx]); }
      else if (e.key === 'Escape') { e.preventDefault(); box.hidden = true; suggest = null; }
    }, true);
    if (document.activeElement === T() || suggest) queueMicrotask(draw);
  }

  // ---------------------------------------------------------------- attachments
  const { rec, recStart, recStop } = recorder(k, S, { addFiles, sendReady, dropSend: (key: string) => { sendWait.delete(key); } });
  // Direct upload browser -> S3 with a form presigned by the hub (type and size enforced). The hub never sees the bytes.
  const MAX_COUNT = 10;
  /** `pasted`: the text of a long paste turned into this file (client/src/paste.ts), offered back as text. */
  type Pending = { cid: string; file: File; preview: string | null; status: 'up' | 'ok' | 'err'; err?: string; ref?: FileRef; pasted?: string };
  const pendings = new Map<string, Pending[]>();   // per draft (same key as drafts)
  const byCid = new Map<string, { key: string; p: Pending }>();
  const fileUrls = new Map<string, { url: string; exp: number }>();
  const asked = new Set<string>();
  const fmtSize = (n: number) => n < 1024 ? t('size_b', { n }) : n < 1048576 ? t('size_kb', { n: Math.round(n / 1024) }) : t('size_mb', { n: (n / 1048576).toFixed(1) });
  const isImg = (mime: string) => INLINE_IMAGE_MIME.includes(mime);
  const isVideo = (mime: string) => INLINE_VIDEO_MIME.includes(mime);

  function addFiles(key: string, space: string, list: File[], pasted?: string) {
    const cur = pendings.get(key) ?? [];
    for (const file of list) {
      if (cur.length >= MAX_COUNT) { S.err = t('err_max_files', { n: MAX_COUNT }); break; }
      const p: Pending = { cid: rand().slice(0, 20), file, preview: isImg(file.type) ? URL.createObjectURL(file) : null, status: 'up', ...(pasted !== undefined ? { pasted } : {}) };
      const max = maxFileBytes(baseMime(file.type));
      if (file.size > max) { p.status = 'err'; p.err = t('att_too_large', { n: max / 1048576 }); }
      else if (!file.size) { p.status = 'err'; p.err = t('att_empty'); }
      else { byCid.set(p.cid, { key, p });
        if (!send({ type: 'upload', client_id: p.cid, space, name: file.name || 'image.png', mime: baseMime(file.type) || 'application/octet-stream', size: file.size })) { byCid.delete(p.cid); p.status = 'err'; p.err = t('att_failed'); } }
      cur.push(p);
    }
    pendings.set(key, cur);
    sendReady();
    render();
  }
  async function onUploadReady(f: Extract<HubFrame, { type: 'upload.ready' }>) {
    const e = byCid.get(f.client_id); if (!e) return;
    const body = new FormData();
    for (const [k, v] of Object.entries(f.post.fields)) body.append(k, v);
    body.append('file', e.p.file); // the file must be the last field of the S3 form
    try {
      const r = await fetch(f.post.url, { method: 'POST', body });
      if (!r.ok) throw new Error(String(r.status));
      e.p.status = 'ok'; e.p.ref = f.file;
    } catch { e.p.status = 'err'; e.p.err = t('att_failed'); }
    byCid.delete(f.client_id);
    sendReady();
    render();
  }
  function uploadFailed(cid: string, code: string) {
    const e = byCid.get(cid); if (!e) return false;
    const k = `err_${code}`;
    e.p.status = 'err'; e.p.err = hasKey(k) ? t(k) : code; byCid.delete(cid); sendReady(); return true;
  }
  /**
   * Text to send now: a message can be only an attachment. Send pressed while the draft records or uploads: the
   * recording stops and is attached, the draft waits in `sendWait` (Send button « Sending… ») and `sendReady` sends it
   * once every upload is done; '' meanwhile. A successful send clears the error line.
   */
  const sendWait = new Map<string, () => void>();   // draft key -> its send, run once the uploads are done
  /** « Reply by voice » of the recording panel, remembered on this device (off by default: a text answer only). */
  const VR_KEY = 'briefling.voiceReply';
  const voiceReplyOn = () => { try { return localStorage.getItem(VR_KEY) === '1'; } catch { return false; } };
  const setVoiceReply = (on: boolean) => { try { if (on) localStorage.setItem(VR_KEY, '1'); else localStorage.removeItem(VR_KEY); } catch { /* private mode */ } };
  const recording = (key: string) => rec.on && rec.key === key;
  const uploading = (key: string) => (pendings.get(key) ?? []).some(p => p.status === 'up');
  function msgText(ta: HTMLTextAreaElement, att: ReturnType<typeof attachments>, go: () => void) {
    if (sendWait.has(att.key)) return '';
    if (recording(att.key) || uploading(att.key)) { if (recording(att.key)) d.unlock(); sendWait.set(att.key, go); S.err = ''; recStop(false); render(); return ''; }
    const text = ta.value.trim() || (att.payload().files ? ' ' : '');
    if (text) S.err = '';
    return text;
  }
  /** Runs the sends waiting on a recording or an upload; an upload that failed sends nothing (draft and chip stay). */
  function sendReady() {
    for (const [key, go] of sendWait) {
      if (recording(key) || uploading(key)) continue;
      sendWait.delete(key);
      if ((pendings.get(key) ?? []).some(p => p.status === 'err')) S.err = t('err_not_sent'); else go();
    }
  }
  /** Under this, a press on the mic is a tap: the recording panel stays open (Send / Cancel). */
  const HOLD_MS = 400;
  /**
   * Push to talk: the press starts recording at once; released after HOLD_MS it sends
   * (the composer's Send: stop, upload, post), released sooner it was a tap and the panel stays. Listened on the
   * window: the mic leaves the bar as soon as the panel shows, under the finger. A cancelled pointer (the system took
   * the gesture) drops a held recording. A keyboard click (detail 0) only opens the panel.
   */
  function holdToTalk(key: string, space: string, send: () => void) {
    if (rec.on) return;
    const t0 = Date.now();
    d.unlock(false); void recStart(key, space);
    const end = (e: Event) => {
      window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      // A hold counts once the recorder has RUN for HOLD_MS: the mic can take seconds to come (Bluetooth), and a finger
      // held through « Preparing the mic… » then lifted as the time shows sent a 40 ms take (car trace: nothing kept,
      // « Microphone unavailable »). Released sooner: a tap, the panel stays.
      if (Date.now() - t0 < HOLD_MS || !rec.mr || Date.now() - rec.start < HOLD_MS) return;
      if (e.type === 'pointercancel') recStop(true); else send();
    };
    window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  }
  function attachments(key: string, space: string, ta: HTMLTextAreaElement) {
    const list = () => pendings.get(key) ?? [];
    on(ta, 'paste', (e: ClipboardEvent) => {
      const fs = [...(e.clipboardData?.files ?? [])];
      if (fs.length) { e.preventDefault(); addFiles(key, space, fs); return; }
      // A long text goes up as a .txt (its chip puts it back as text): the message stays readable, the agent gets the file.
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!isLongPaste(text)) return;
      e.preventDefault();
      addFiles(key, space, [new File([text], pasteName(new Date()), { type: 'text/plain' })], text);
    });
    const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e: Event) => { const el = e.target as HTMLInputElement; addFiles(key, space, [...(el.files ?? [])]); el.value = ''; } }) as HTMLInputElement;
    const remove = (p: Pending) => { if (p.preview) URL.revokeObjectURL(p.preview); byCid.delete(p.cid); pendings.set(key, list().filter(x => x !== p)); render(); };
    /** « Back to text »: the paste goes into the composer at the caret, its attachment is dropped. */
    const unpaste = (p: Pending) => {
      const el = cur(ta), len = el.value.length;
      const r = insertAt(el.value, el.selectionStart ?? len, el.selectionEnd ?? len, p.pasted ?? '');
      el.value = r.value; el.setSelectionRange(r.caret, r.caret); el.dispatchEvent(new Event('input')); el.focus();
      remove(p);
    };
    const chips = list().length ? h('div', { class: 'att-list' }, ...list().map(p => h('div', { class: `att ${p.status}${p.pasted !== undefined ? ' pasted' : ''}`, title: p.err ?? p.file.name },
      p.preview ? h('img', { src: p.preview, alt: '' }) : h('span', { class: 'att-ico' }, icon(isAudio(baseMime(p.file.type)) ? 'audio' : 'file') as unknown as Node),
      h('span', { class: 'att-name' }, p.file.name || t('image')),
      h('span', { class: 'att-meta' }, p.status === 'up' ? t('att_uploading') : p.status === 'err' ? p.err! : fmtSize(p.file.size)),
      p.pasted !== undefined ? h('button', { class: 'att-unpaste', type: 'button', onclick: () => unpaste(p) }, t('att_unpaste')) : null,
      h('button', { class: 'att-x', title: t('remove'), 'aria-label': t('remove'), onclick: () => remove(p) }, '×')))) : null;
    const recHere = rec.on && rec.key === key;
    // Recording panel above the field (a real voice mode, no red button next to the field): a big mic,
    // live level bars (moved in place by the recorder), the time (ticked in place), « Reply by voice », Cancel. Sending is
    // the composer's own Send below (a second Send in the panel was a duplicate).
    const recPanel = recHere ? h('div', { class: 'rec-panel', role: 'status', 'data-k': `rec-panel:${key}` },
      h('div', { class: 'rec-row' },
        h('span', { class: 'rec-mic', 'aria-hidden': 'true' }, icon('mic', 22) as unknown as Node),
        h('span', { class: 'rec-lvl', 'aria-hidden': 'true' }, ...Array.from({ length: LIVE_BARS }, () => h('i', {}))),
        // Until the recorder really runs (the mic can take seconds to come, Bluetooth in a car): no time, « Preparing
        // the mic… », so nothing is said into a recording that has not started.
        rec.mr ? h('span', { class: 'rec-time', 'aria-label': t('recording') }, fmtDur((Date.now() - rec.start) / 1000))
          : h('span', { class: 'rec-time rec-prep' }, t('rec_preparing'))),
      h('div', { class: 'rec-row' },
        h('label', { class: 'rec-vr' }, h('input', { type: 'checkbox', checked: voiceReplyOn(), 'data-k': `rec-vr:${key}`,
          onchange: (e: Event) => setVoiceReply((e.target as HTMLInputElement).checked) }), t('rec_voice_reply')),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn ghost', type: 'button', 'data-k': `rec-cancel:${key}`, onclick: () => recStop(true) }, t('rec_cancel')))) : null;
    const canRec = !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
    return {
      chips: recPanel || chips ? h('div', {}, recPanel, chips) : null,
      /** Attach + the mic. The mic opens the recording panel; the composer's Send then stops the recording, attaches
       *  it and posts once uploaded (msgText). A lead's voice note then has the reply read aloud
       *  (client/src/voicemodeview.ts); the mic tap stops a reading, the send unlocks the audio outputs. */
      clip: (send: () => void) => h('span', { class: 'att-btns' }, input, iconBtn('paperclip', t('attach'), () => cur(input).click()),
        !canRec || recHere ? null : iconBtn('mic', t('record'), (e: Event) => { if ((e as MouseEvent).detail === 0) { d.unlock(false); recStart(key, space); } }, {
          class: 'btn ic rec-go', disabled: rec.on, 'data-k': `rec-go:${key}`, oncontextmenu: (e: Event) => e.preventDefault(),
          onpointerdown: (e: PointerEvent) => { if (e.button === 0) holdToTalk(key, space, send); } })),
      key,
      drop: {
        ondragover: (e: DragEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('dropping'); },
        ondragleave: (e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove('dropping'),
        ondrop: (e: DragEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.remove('dropping'); addFiles(key, space, [...(e.dataTransfer?.files ?? [])]); },
      },
      /** Files of the post; `voiceReply` when one is a recording and « Reply by voice » is ticked (Message.voiceReply). */
      payload: (): { files?: string[]; voiceReply?: true } => {
        const ok = list().filter(p => p.status === 'ok');
        if (!ok.length) return {};
        return { files: ok.map(p => p.ref!.id), ...(voiceReplyOn() && sentVoice(ok.map(p => p.file)) ? { voiceReply: true as const } : {}) };
      },
      clear: () => { for (const p of list()) if (p.preview) URL.revokeObjectURL(p.preview); pendings.delete(key); },
    };
  }
  /** Read URLs asked from the hub in batches, asked again before they expire (10 min on the S3 side). */
  let askTimer: number | undefined;
  function urlFor(fid: string): string | null {
    const u = fileUrls.get(fid);
    if (u && u.exp > Date.now()) return u.url;
    if (!asked.has(fid)) {
      asked.add(fid);
      clearTimeout(askTimer);
      askTimer = window.setTimeout(() => {
        const ids = [...asked]; asked.clear();
        for (let i = 0; i < ids.length; i += 50) send({ type: 'files', ids: ids.slice(i, i + 50) });
      }, 30);
    }
    return null;
  }
  /** An image that loads makes the thread or the Lounge feed longer: we stay stuck to the bottom if we were there,
   *  read from the state before the growth (any image height); a scroller not tracked keeps the 500 px heuristic. */
  const stickToBottom = (e: Event) => {
    const c = (e.target as HTMLElement).closest('.msgs, .feed-msgs');
    if (c && !d.keepAtEnd(c) && c.scrollHeight - c.scrollTop - c.clientHeight < 500) c.scrollTop = c.scrollHeight;
  };
  // Image strip (client/src/imagestrip.ts): where each band is scrolled to, kept across renders (morphdom resets the
  // classes the scroll handler sets). `end`: nothing more to the right (no fade, no ›), also when it all fits.
  const strips = new Map<string, { start: boolean; end: boolean }>();
  function syncStrip(row: HTMLElement) {
    const box = row.parentElement, id = box?.dataset.strip;
    if (!box || !id) return;
    const st = { start: row.scrollLeft <= 2, end: row.scrollLeft + row.clientWidth >= row.scrollWidth - 2 };
    strips.set(id, st);
    box.classList.toggle('at-start', st.start); box.classList.toggle('at-end', st.end);
  }
  function stripStep(e: MouseEvent, dir: -1 | 1) {
    const row = (e.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('.strip-row');
    row?.scrollBy({ left: dir * Math.max(170, row.clientWidth * 0.8), behavior: 'smooth' });
  }
  /** `run`: every image of a run of image messages folded into `m` (imageRuns); else `m`'s own. */
  function filesEl(m: Message, run?: FileRef[]) {
    if (!m.files?.length) return null;
    const imgs = run ?? m.files.filter(f => isImg(f.mime)), vids = m.files.filter(f => isVideo(f.mime)), auds = m.files.filter(f => isAudio(f.mime));
    const docs = m.files.filter(f => !isImg(f.mime) && !isVideo(f.mime) && !isAudio(f.mime));
    const loaded = (e: Event) => { stickToBottom(e); const row = (e.target as HTMLElement).closest<HTMLElement>('.strip-row'); if (row) syncStrip(row); };
    const medias = imgs.map(f => {
      const u = urlFor(f.id);
      return u ? h('div', { class: 'media', 'data-fid': f.id },
          h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', title: f.name,
            // Plain click: in-app viewer; Cmd/Ctrl/Shift/middle click keep the link's new tab or window.
            onclick: (e: MouseEvent) => { if (opensViewer(e)) { e.preventDefault(); openViewer(m.thread, f.id); } } }, h('img', { src: u, alt: f.name, loading: 'lazy', onload: loaded })), dlButton(f))
        : h('div', { class: 'img-ph' }, f.name);
    });
    const st = strips.get(m.id) ?? { start: true, end: false };
    const strip = imgs.length >= STRIP_MIN ? h('div', { class: `strip${st.start ? ' at-start' : ''}${st.end ? ' at-end' : ''}`, 'data-strip': m.id },
      h('div', { class: 'imgs strip-row', onscroll: (e: Event) => syncStrip(e.currentTarget as HTMLElement) }, ...medias),
      h('button', { class: 'strip-nav prev', type: 'button', 'aria-label': t('strip_prev'), onclick: (e: MouseEvent) => stripStep(e, -1) }, icon('chevronLeft', 18) as unknown as Node),
      h('button', { class: 'strip-nav next', type: 'button', 'aria-label': t('strip_next'), onclick: (e: MouseEvent) => stripStep(e, 1) }, icon('chevronRight', 18) as unknown as Node),
      h('div', { class: 'strip-n' }, k.tn('strip_count', imgs.length))) : null;
    return h('div', { class: 'files' },
      strip ?? (imgs.length ? h('div', { class: 'imgs' }, ...medias) : null),
      ...vids.map(videoEl),
      ...auds.map(audioEl),
      ...docs.map(f => {
        const u = urlFor(f.id);
        const chip = h(u ? 'a' : 'span', { class: 'doc', ...(u ? { href: u, rel: 'noopener noreferrer' } : {}) },
          h('span', { class: 'att-ico' }, icon('file') as unknown as Node), h('span', { class: 'att-name' }, f.name), h('span', { class: 'att-meta' }, fmtSize(f.size)));
        return baseMime(f.mime) === 'text/plain' ? textDoc(f, u, chip) : chip;
      }));
  }
  // Text attachments (a long paste): the first lines under the chip, a click shows it all. Read once per file
  // (CORS GET on the files bucket, like the audio waveform); unreadable or too big: the chip alone.
  const texts = new Map<string, string | null>();
  const openTexts = new Set<string>();
  async function loadText(fid: string, url: string) {
    texts.set(fid, null);
    try { const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); texts.set(fid, await r.text()); }
    catch { return; }
    render();
    requestAnimationFrame(() => document.querySelectorAll('.msgs, .feed-msgs').forEach(c => d.keepAtEnd(c)));
  }
  function textDoc(f: FileRef, u: string | null, chip: HTMLElement) {
    if (u && !texts.has(f.id) && f.size <= PREVIEW_MAX_BYTES) void loadText(f.id, u);
    const body = texts.get(f.id);
    if (typeof body !== 'string' || !body.trim()) return chip;
    const open = openTexts.has(f.id), p = previewOf(body);
    const toggle = () => { if (open) openTexts.delete(f.id); else openTexts.add(f.id); render(); };
    return h('div', { class: 'txt-doc', 'data-fid': f.id }, chip,
      h('pre', { class: `txt-body${open ? ' open' : ''}${p.more ? ' more' : ''}`, // Unfolded, a click selects text to copy: only the button folds it back.
        ...(p.more && !open ? { onclick: toggle, title: t('txt_show_all') } : {}) },
        open ? body : p.head),
      p.more ? h('button', { class: 'pb-more txt-more', type: 'button', 'aria-expanded': String(open), onclick: toggle },
        h('span', {}, t(open ? 'txt_fold' : 'txt_show_all')), icon(open ? 'chevronUp' : 'chevronDown', 14) as unknown as Node) : null);
  }
  return { noteMentions, attachMentions, pendings, fileUrls, fmtSize, addFiles, onUploadReady, uploadFailed, sendWait, msgText, attachments, urlFor, stickToBottom, filesEl };
}
/** A composer's attachments (`attachments()` above). */
export type Attachments = ReturnType<ReturnType<typeof attachmentsModule>['attachments']>;
/** The part of main.ts' app state the composer reads or writes. */
export interface ComposerShared {
  me: string; err: string; editing: Editing | null; trusted: Set<string>;
  threads: Map<string, PublicThread>; msgs: Map<string, Map<string, Message>>; presence: Map<string, Presence[]>;
  typing: Typing;
}
export interface ComposerDeps {
  rand(): string;
  cap(s: string): string;
  iconBtn(name: string, text: string, onclick: (e: Event) => void, extra?: Record<string, any>): HTMLElement;
  keyed<T extends Element | null>(el: T, k: string): T;
  costEl(f: PublicThread, where: 'crumb' | 'bar'): HTMLElement | null;
  openSecret(f: PublicThread): void;
  noteMentions(space: string, text: string): void;
  pendings: Map<string, unknown[]>;
  sendWait: Map<string, () => void>;
  /** Voice mode of the composer (client/src/voicemodeview.ts). */
  voiceMode: {
    playerEl(f: PublicThread): HTMLElement | null;
    typed(thread: string, text: string): void;
  };
  /** Voice channel (client/src/previewview.ts). */
  pvOpen(): { voice?: unknown; thread: string } | null;
  openPreview(line: Message): void;
  askVoice(f: PublicThread): void;
  /** Another layer holds Esc and Enter: search palette, profile dialog, image viewer. */
  paletteOn(): boolean;
  /** « Replying to X » banner of the conversation's composer (client/src/replyview.ts), and its Esc. */
  replyBanner(f: PublicThread): HTMLElement | null;
  replyCancel(thread: string): boolean;
  profileOn(): boolean;
  viewerOn(): boolean;
}

export function composerModule(k: UiKit, S: ComposerShared, d: ComposerDeps) {
  const { h, icon, t, tn, render, errText, send } = k;
  // ---------------------------------------------------------------- « X is typing… » (client/src/typing.ts)
  const typingOn = new Map<string, number>(); // conversation → when my composer last sent « on »
  function typed(thread: string, text: string) {
    const fr = typingFrame(typingOn.get(thread), text, Date.now());
    if (!fr || !k.post({ type: 'typing.set', thread, ...(fr === 'off' ? { off: true } : {}) })) return;
    if (fr === 'on') typingOn.set(thread, Date.now()); else typingOn.delete(thread);
  }
  /** The line under the conversation, above its composer: the other members typing there (none: nothing). */
  function typingEl(f: PublicThread) {
    const ids = typersOf(S.typing, f.id, Date.now());
    if (!ids.length) return null;
    const names = ids.map(id => k.people(f.space).find(p => p.id === id)?.name ?? k.personName(id) ?? id.slice(0, 6));
    return h('div', { class: 'typing', 'data-k': `typing:${f.id}`, role: 'status', 'aria-live': 'polite' }, tn('typing', names.length, { who: typingWho(names, lang()) }));
  }
  const { rand, cap, iconBtn, keyed, costEl, openSecret, noteMentions, pendings, sendWait, pvOpen, openPreview, askVoice, paletteOn, profileOn, viewerOn } = d;
  // ---------------------------------------------------------------- edit the last message (↑ in the empty composer)
  /**
   * Composer of a conversation (thread or Lounge topic), with the edit of one's last message: ↑ in the empty field opens
   * it (rules in client/src/edit.ts and protocol/edit.ts). While editing, the field holds the edited text (never written
   * to the thread's draft) and Enter / Save sends `message.edit`; while the agent works, a confirm line above the composer
   * offers to stop it first, then waits for its turn end. Returned in `.foot` (display:contents) with the error line:
   * every child keyed, so a hint or the confirm line showing up above the composer keeps it (and its focus) in place.
   * Keys carry the conversation id: the Lounge feed and its open topic render a composer each in the same page, and
   * patch() looks keys up page-wide, so a shared key made morphdom reuse the wrong one and leave a second composer.
   */
  function editableComposer(f: PublicThread, ta: HTMLTextAreaElement, sug: HTMLElement, att: Attachments, post: () => void) {
    // Voice channel open on this conversation: its panel takes the composer's place (voiceDock), the messages stay visible.
    if (pvOpen()?.voice && pvOpen()!.thread === f.id) return h('div', { class: 'vc-host', 'data-k': `vc-host:${f.id}`, 'data-keep': '' });
    const ed = S.editing?.thread === f.id ? S.editing : null, agent = cap(f.owner);
    if (ed?.phase === 'edit') { ta.value = ed.text; on(ta, 'input', (e: Event) => { if (S.editing === ed) ed.text = (e.currentTarget as HTMLTextAreaElement).value; }); }
    else { bindDraft(ta, f.id); on(ta, 'input', (e: Event) => { const v = (e.currentTarget as HTMLTextAreaElement).value; typed(f.id, v); d.voiceMode.typed(f.id, v); }); }
    if (ed && ed.phase !== 'edit') ta.disabled = true; // confirm: Enter goes to « Stop and edit »; stopping: nothing to type yet
    const submit = () => { const e = S.editing?.thread === f.id ? S.editing : null; if (!e) { post(); typed(f.id, cur(ta).value); } else if (e.phase === 'edit') saveEdit(f, ta); else if (e.phase === 'confirm') confirmStop(f); };
    onEnterSend(ta, submit);
    on(ta, 'keydown', (e: KeyboardEvent) => {
      if (e.defaultPrevented) return; // handled by the @ suggestions
      if (e.key === 'Escape' && S.editing?.thread === f.id) { e.preventDefault(); cancelEdit(); return; }
      if (e.key === 'Escape' && d.replyCancel(f.id)) { e.preventDefault(); return; }
      if (!isEditKey(e, cur(ta).value, !cur(sug).hidden, !!S.editing) || pendings.get(f.id)?.length) return;
      if (startEdit(f)) e.preventDefault();
    });
    const acts = (...kids: Node[]) => h('div', { class: 'ea-acts' }, h('button', { class: 'btn', onclick: cancelEdit }, t('cancel')), ...kids);
    const above = ed?.phase === 'confirm' ? h('div', { class: 'edit-ask', role: 'status' }, h('span', { class: 'ea-t' }, t('edit_ask', { agent })),
        acts(h('button', { class: 'btn pri', onclick: () => confirmStop(f) }, t('edit_stop'))))
      : ed?.phase === 'stopping' ? h('div', { class: 'edit-ask waiting', role: 'status' }, h('span', { class: 'pulse' }), h('span', { class: 'ea-t' }, t('edit_waiting', { agent })), acts())
        : null;
    const bar = ed?.phase === 'edit'
      ? h('div', { class: 'bar' }, h('span', { class: 'grow edit-lbl' }, icon('pencil', 13) as unknown as Node, h('b', {}, t('edit_label')), touchOnly() ? null : h('span', { class: 'edit-keys' }, t('edit_keys'))),
        h('button', { class: 'btn ghost', onclick: cancelEdit }, t('cancel')), h('button', { class: 'btn pri', onclick: submit }, t('save')))
      : h('div', { class: 'bar' }, att.clip(submit), S.trusted.has(f.space) ? iconBtn('key', t('secret_btn', { agent }), () => openSecret(f), { 'data-k': `secret-btn:${f.id}` }) : null, h('span', { class: 'grow' }), costEl(f, 'bar'), voiceBtn(f), sendBtn(f.id, submit, t('send')));
    return h('div', { class: 'foot' }, S.err ? h('div', { class: 'err', 'data-k': `err:${f.id}` }, S.err) : null, keyed(above, `ask:${f.id}`), typingEl(f), d.voiceMode.playerEl(f),
      h('div', { class: `composer${ed?.phase === 'edit' ? ' editing' : ''}`, 'data-k': `composer:${f.id}`, 'data-th': f.id, ...(ed ? {} : att.drop) }, sug, ed ? null : d.replyBanner(f), ed ? null : att.chips, ta, bar));
  }
  /** An agent shares its voice in this conversation (a lead only, like the card's button): « Voice » switches the composer
   *  to the voice mode (voiceDock). The tap closes the keyboard first: the textarea leaves with it anyway. */
  function voiceBtn(f: PublicThread) {
    if (f.general) return null; // General: no agent turn there
    const act = voiceAction(S.msgs.get(f.id)?.values() ?? [], S.trusted.has(f.space), canTalk(voiceAgentOf(f), S.presence.get(f.space)));
    if (!act) return null;
    const agent = act === 'ask' ? voiceAgentOf(f) : act.line.preview!.agent;
    return h('button', { class: 'btn vc-go', type: 'button', 'data-k': `vc-go:${f.id}`, title: t('voice_mode_tip', { agent: cap(agent) }),
      onclick: () => { (document.activeElement as HTMLElement | null)?.blur(); if (act === 'ask') askVoice(f); else openPreview(act.line); } }, icon('mic', 14) as unknown as Node, t('voice_mode'));
  }
  /** The agent a « Voice » tap asks in this conversation (preview.ts voiceAgent, same rule as the hub). */
  const voiceAgentOf = (th: PublicThread) => voiceAgent(S.msgs.get(th.id)?.values() ?? [], th.owner, th.kind === 'topic');
  /** Send button of a composer; while its draft waits on a recording or an upload: disabled, spinner, « Sending… ».
   *  The press keeps the focus in the textarea (no `pointerdown`/`mousedown` default): on a phone, losing it closed the
   *  keyboard and resized the page between touch and click, so the click missed the moved button and nothing was sent
   *  (same remedy as ionic-team/ionic-plugin-keyboard#81 for a Send button). Once sent, the textarea is blurred on
   *  purpose: the keyboard closes after the post, never instead of it. */
  function sendBtn(key: string, go: () => void, text: string) {
    const hold = (e: Event) => e.preventDefault();
    const tap = () => { go(); const a = document.activeElement; if (a instanceof HTMLTextAreaElement) a.blur(); };
    if (!sendWait.has(key)) return h('button', { class: 'btn pri', onpointerdown: hold, onmousedown: hold, onclick: tap }, text);
    const svg = icon('run', 14); svg.setAttribute('class', 'spin');
    return h('button', { class: 'btn pri sending', disabled: true, 'aria-busy': 'true' }, svg as unknown as Node, t('sending'));
  }
  /** ↑ in the empty composer, or the pencil: open the edit of my last message (or the stop confirm), else say why. */
  function startEdit(f: PublicThread): boolean {
    const r = onUp(S.msgs.get(f.id)?.values() ?? [], S.me, f.state === 'run', S.trusted.has(f.space));
    if (!r) return false;
    if (r.kind === 'hint') { editHint(r.hint, cap(f.owner)); render(); }
    else if (r.kind === 'edit') openEdit(editOf(r.msg));
    else { S.err = ''; S.editing = { ...editOf(r.msg), phase: 'confirm' }; render(); setTimeout(() => (document.querySelector(`[data-th="${CSS.escape(f.id)}"]`)?.parentElement?.querySelector('.edit-ask .btn.pri') as HTMLElement | null)?.focus()); }
    return true;
  }
  /** Opens the edit mode: text in the composer, focused, caret at the end; the message scrolled into view if needed. */
  function openEdit(e: Editing) {
    S.err = ''; S.editing = e; render();
    setTimeout(() => {
      const ta = document.querySelector(`.composer[data-th="${CSS.escape(e.thread)}"] textarea`) as HTMLTextAreaElement | null;
      if (!ta || S.editing !== e) return;
      ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
      document.querySelector(`[data-k="m:${CSS.escape(e.msg)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
  }
  /** Esc / Cancel: nothing sent, the composer goes back to the (empty) draft. A turn stopped for this edit stays stopped. */
  function cancelEdit() {
    if (!S.editing) return;
    const th = S.editing.thread;
    S.editing = null; render();
    setTimeout(() => (document.querySelector(`.composer[data-th="${CSS.escape(th)}"] textarea`) as HTMLTextAreaElement | null)?.focus());
  }
  function confirmStop(f: PublicThread) {
    const e = S.editing;
    if (e?.thread !== f.id || e.phase !== 'confirm') return;
    if (send({ type: 'turn.stop', thread: f.id })) e.phase = 'stopping';
    render();
  }
  /** While waiting for the stop (called by render()): open the edit once the turn is over, or say why it can't be. */
  function stepStop(e: Editing) {
    const f = S.threads.get(e.thread), msgs = S.msgs.get(e.thread);
    if (!f || !msgs) return;
    const r = afterStop(msgs.values(), e.msg, S.me, f.state === 'run');
    if (r === 'wait') return;
    const m = msgs.get(e.msg);
    if (r === 'edit' && m) { const next = editOf(m); S.editing = next; setTimeout(() => { if (S.editing === next) openEdit(next); }); }
    else { S.editing = null; editHint(r, cap(f.owner)); }
  }
  function saveEdit(f: PublicThread, ta: HTMLTextAreaElement) {
    const e = S.editing;
    if (e?.thread !== f.id) return;
    e.text = cur(ta).value;
    const a = saveAction(e, !!S.msgs.get(f.id)?.get(e.msg)?.files?.length);
    if (a === 'leave') { cancelEdit(); return; }
    if (a === 'keep') return;
    const cid = rand().slice(0, 20), text = e.text.trim() || ' '; // like a post: a message of files only carries ' '
    if (send({ type: 'message.edit', client_id: cid, thread: f.id, msg: e.msg, rev: e.rev, text })) { e.cid = cid; noteMentions(f.space, text); }
    render();
  }
  /** Why the edit can't be done (↑ refused, or the hub's refusal): a short hint in the error line, gone after a while. */
  function editHint(code: string, agent: string) {
    const k = `edit_${code}`, text = hasKey(k) ? t(k, { agent }) : errText(code);
    S.err = text;
    window.setTimeout(() => { if (S.err === text) { S.err = ''; render(); } }, 6000);
  }
  // Esc cancels the edit wherever the focus is (confirm and stopping disable the field); Enter confirms the stop.
  document.addEventListener('keydown', (e) => {
    const ed = S.editing;
    if (!ed || e.defaultPrevented || paletteOn() || profileOn() || viewerOn()) return;
    if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
    else if (e.key === 'Enter' && ed.phase === 'confirm' && !(e.target as Element | null)?.closest?.('button, input, textarea, select, a')) {
      const f = S.threads.get(ed.thread); if (f) { e.preventDefault(); confirmStop(f); }
    }
  });
  // Like Slack: Enter sends, Shift+Enter goes to a new line. No send during an IME composition (dead keys, etc.).
  // The @ autocompletion intercepts Enter before (listens in the capture phase).
  // Touch screen without a mouse (phone keyboard, no Shift): Enter goes to a new line, the Send button sends (like Slack mobile).
  // Message fields: no browser AutoFill (iOS offered to fill a contact address or a login in the composer). A hint only,
  // Safari may still guess from the context.
  const NO_AUTOFILL = { autocomplete: 'off', name: 'message' };
  const touchOnly = () => matchMedia('(hover: none) and (pointer: coarse)').matches;
  function onEnterSend(ta: HTMLTextAreaElement, go: () => void) {
    on(ta, 'keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || touchOnly()) return;
      e.preventDefault(); go();
    });
  }
  const drafts = new Map<string, string>();   // input in progress per thread (kept when switching threads)
  function bindDraft(el: HTMLInputElement | HTMLTextAreaElement, key: string) {
    el.value = drafts.get(key) ?? '';
    el.dataset.draft = key;
    on(el, 'input', (e: Event) => drafts.set(key, (e.currentTarget as HTMLInputElement).value));
  }
  return { editableComposer, voiceAgentOf, sendBtn, startEdit, stepStop, editHint, NO_AUTOFILL, touchOnly, onEnterSend, drafts, bindDraft };
}
