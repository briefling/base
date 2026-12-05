// Voice mode of the composer (leads): talk + listen in one conversation, no switch of its own (one mic,
// no « Voice mode » button). The composer's mic records; while it records it becomes « Send the voice note ». Sending
// a voice note recorded in the app turns the mode on in that conversation, typing in the field or leaving the
// conversation turns it off. The agent's audio notes that follow are played (client/src/voicemode.ts decides which):
// only the agent's own voice, never the OS voice, so a reply without an audio note stays silent.
// While it plays, a line above the field (« Marcel parle… », Pause / Stop). Playing stops when I tap the mic again,
// post, tap Stop or leave the mode.
import type { Message, PublicThread } from '../../protocol/frames.ts';
import { isAudio } from './audio.ts';
import type { UiKit } from './modules.ts';
import { arm, disarm, followStep, newFollow, sentVoice, type VmItem } from './voicemode.ts';

export interface VoiceModeShared { me: string; sel: string | null; msgs: Map<string, Map<string, Message>>; trusted: Set<string>; threads: Map<string, PublicThread> }
export interface VoiceModeDeps {
  /** Read URL of a file, null while the hub has not given it (asked by the call). */
  urlFor(fid: string): string | null;
}

/** An agent audio URL that does not come in this delay: that note is skipped. */
const URL_WAIT_MS = 8000;

export function voiceModeModule(k: UiKit, S: VoiceModeShared, d: VoiceModeDeps) {
  const { h, t, icon, render, personName } = k;
  const vm = { thread: '', follow: newFollow(), queue: [] as VmItem[], cur: null as VmItem | null, playing: false, paused: false,
    speaker: '', gen: 0, el: null as HTMLAudioElement | null };
  const audioEl = () => vm.el ??= new Audio();

  /** Stops what is read and drops the queue; `gen` makes a late `end` of the old item a no-op. */
  function hush(quiet = false) {
    vm.gen++; vm.queue = []; vm.cur = null; vm.paused = false;
    if (vm.el && vm.el.src) { vm.el.pause(); vm.el.removeAttribute('src'); vm.el.load(); }
    if (vm.playing) { vm.playing = false; if (!quiet) render(); }
  }
  function next() {
    const it = vm.cur = vm.queue.shift() ?? null;
    const was = vm.playing;
    vm.playing = !!it;
    if (was !== vm.playing) render();
    if (!it) return;
    const gen = vm.gen;
    play(it.fid, gen).then(() => { if (gen === vm.gen) next(); }); // a note that cannot play is skipped
  }
  /** Plays one audio file to its end; false when it cannot (no URL in time, playback refused or broken). */
  async function play(fid: string, gen: number): Promise<boolean> {
    let url = d.urlFor(fid);
    for (const t0 = Date.now(); !url && Date.now() - t0 < URL_WAIT_MS && gen === vm.gen;) {
      await new Promise(r => setTimeout(r, 500)); // urlFor asks the hub again at each call
      url = d.urlFor(fid);
    }
    if (!url || gen !== vm.gen) return false;
    const el = audioEl();
    return new Promise<boolean>(resolve => {
      el.onended = () => resolve(true);
      el.onerror = () => resolve(false);
      el.src = url!;
      el.play().catch(() => { if (!vm.paused) resolve(false); });
    });
  }
  function pause() {
    if (!vm.playing || vm.paused || !vm.cur) return;
    vm.paused = true;
    vm.el?.pause();
    render();
  }
  function resume() {
    if (!vm.paused) return;
    vm.paused = false;
    if (vm.el?.src) vm.el.play().catch(() => {});
    else next();
    render();
  }
  function enqueue(items: VmItem[]) {
    if (!items.length) return;
    vm.queue.push(...items);
    if (!vm.playing) next();
  }

  const isOn = (thread: string) => vm.thread === thread;
  /** The audio output unlocked inside a tap (iOS plays nothing that a gesture did not start once). `play` false (the
   *  mic tap): only stop the reading; playing then, even muted, put iOS in playback before the mic and made a
   *  Bluetooth headset switch twice, so the output is unlocked by the tap that sends the note instead. */
  function unlock(play = true) {
    barge(); // I talk again: the reply being read stops there
    if (!play) return;
    const el = audioEl(); el.muted = true; el.play().catch(() => {}).finally(() => { el.muted = false; });
  }
  const allowed = (f: PublicThread) => !f.general && S.trusted.has(f.space) && typeof MediaRecorder !== 'undefined';
  function stop() { hush(); disarm(vm.follow); vm.thread = ''; render(); }
  /** I start talking: the reply being read stops there. */
  function barge() { if (vm.thread) { hush(); disarm(vm.follow); } }
  /** A key typed in the field of `thread`: typing leaves the voice mode. */
  function typed(thread: string, text: string) { if (isOn(thread) && text.trim()) stop(); }

  /** A message event of any conversation (main.ts). */
  function onMessage(m: Message, created: boolean) {
    if (m.notice || m.preview || m.deleted) return;
    const mine = m.author.id === S.me && m.author.kind === 'human';
    // My voice note in the conversation on screen turns the mode on there by itself
    if (mine && created && !isOn(m.thread) && m.thread === S.sel && sentVoice(m.files)) {
      const f = S.threads.get(m.thread);
      if (f && allowed(f)) { hush(true); disarm(vm.follow); vm.thread = f.id; }
    }
    if (!vm.thread || m.thread !== vm.thread) return;
    if (mine) {
      if (created) { hush(); arm(vm.follow, S.msgs.get(m.thread)?.keys() ?? [m.id]); render(); }
      return;
    }
    if (m.author.kind !== 'agent') return;
    const audio = (m.files ?? []).filter(x => isAudio(x.mime)).map(x => x.id);
    const items = followStep(vm.follow, { id: m.id, audio });
    if (items.length) vm.speaker = m.author.id;
    enqueue(items);
  }

  /** Above the field while a note plays: who speaks, Pause / Resume, Stop. */
  function playerEl(f: PublicThread) {
    if (!isOn(f.id) || !vm.playing) return null;
    const who = personName(vm.speaker) ?? vm.speaker;
    return h('div', { class: `vm-player${vm.paused ? ' paused' : ''}`, role: 'status', 'data-k': `vm-player:${f.id}` },
      h('span', { class: 'vm-eq', 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {})),
      h('span', { class: 'vm-who' }, t(vm.paused ? 'vm_paused' : 'vm_speaking', { agent: who })),
      h('button', { class: 'btn ghost vm-pause', type: 'button', 'data-k': `vm-pause:${f.id}`, onclick: () => (vm.paused ? resume() : pause()) },
        icon(vm.paused ? 'play' : 'pause', 13) as unknown as Node, t(vm.paused ? 'vm_resume' : 'vm_pause')),
      h('button', { class: 'btn ghost vm-hush', type: 'button', 'data-k': `vm-hush:${f.id}`, onclick: () => hush() },
        icon('stop', 13) as unknown as Node, t('vm_hush')));
  }
  /** Called at each render with the conversation on screen: another one (or none) ends the mode. */
  function leftIfNot(shown: string | null) { if (vm.thread && vm.thread !== shown) { hush(true); disarm(vm.follow); vm.thread = ''; } }
  return { playerEl, onMessage, leftIfNot, typed, unlock, isOn, stop };
}
