// Audio recorder of the composer (MediaRecorder). Its own file since the modules refactor: main.ts' composer reads
// `rec` (`on` = recording, its draft key, its start) and calls `recStart` / `recStop`.
import type { UiKit } from './modules.ts';
import { baseMime, recMime, recName, fmtDur, liveLevels, REC_MAX_MS, REC_BITS } from './audio.ts';
import { trace } from './notiftrace.ts';

/** A take shorter than this is not kept; a muted track gets this long to come live; the mic reopens this many times at most. */
const MIN_TAKE_MS = 1000, LIVE_WAIT_MS = 1500, MAX_RESTARTS = 3;

/** The part of main.ts' app state the recorder writes. */
export interface RecorderShared { err: string }
export interface RecorderDeps {
  /** Adds files to the pending attachments of a draft (same path as a dropped file). */
  addFiles(key: string, space: string, list: File[]): void;
  /** A send that waited for the recording goes now. */
  sendReady(): void;
  /** The recording kept nothing: the send waiting on it is dropped (the draft stays). */
  dropSend(key: string): void;
}

export function recorder(k: UiKit, S: RecorderShared, d: RecorderDeps) {
  const { t, render } = k;
  const { addFiles, sendReady, dropSend } = d;
  // ---------------------------------------------------------------- audio: recorder
  // MediaRecorder (native, no dependency). The recording belongs to one composer (draft key); Stop turns it into
  // pending attachments of that draft (same upload path as a dropped file), Cancel drops it. The microphone is released
  // as soon as the recording ends. Auto stop at REC_MAX_MS.
  // A Bluetooth headset switching to its mic profile (car, iPhone) mutes or ends the first track: the
  // recorder waits for a live track before starting, opens the mic again when the track ends (the next take is a file
  // of its own: two WebM recordings do not join into one), and drops a take under MIN_TAKE_MS or digitally silent (it
  // was only the WebM header). Nothing kept: « Microphone unavailable, try again », the draft stays.
  // `on`: a recording is under way, from the tap until its files are handed over (mr is null while the mic reopens).
  const rec = { on: false, key: '', space: '', mr: null as MediaRecorder | null, stream: null as MediaStream | null, start: 0, timer: 0,
    cancel: false, stopping: false, restarts: 0, takes: [] as File[] };
  // Live level meter (Web Audio AnalyserNode, no dependency): its bars (`.rec-lvl i` of the recording panel) are set
  // in place each frame, no render. The AudioContext is made once the mic is live (see recStart), and
  // the analyser goes to the output through a gain at 0: Safari runs no node that does not reach `destination`.
  // It also tells a silent take: `ran` frames read while the context runs, `heard` once a sample is not exactly 0 (a
  // real mic always has some noise; a muted track gives zeros). Too few frames read: no verdict, the take is kept.
  // Mic trace (Bluetooth headset that hesitates to give its mic, car): each step goes to the device's diagnosis trace
  // (notiftrace.ts, Account › Preferences), `mic <step> +<ms since the tap>`: the AudioContext, each getUserMedia and
  // its track (device label, muted, state), the track's mute / unmute / ended, a device change, each take and its fate.
  let tap = 0;
  const mic = (ev: string, info = '') => void trace('page', `mic ${ev}`, `+${Date.now() - tap}${info ? ' ' + info : ''}`);
  const trackInfo = (tr: MediaStreamTrack | undefined) => tr ? `"${tr.label.slice(0, 60)}" muted=${tr.muted ? 1 : 0} ${tr.readyState}` : 'no track';
  const watch = (tr: MediaStreamTrack) => { for (const ev of ['mute', 'unmute', 'ended'] as const) tr.addEventListener(ev, () => mic(`track ${ev}`, trackInfo(tr))); };
  const devices = () => mic('devicechange');
  const meter = { ctx: null as AudioContext | null, raf: 0, an: null as AnalyserNode | null, src: null as MediaStreamAudioSourceNode | null, ran: 0, heard: false };
  function meterStart(ctx: AudioContext | null) {
    if (!ctx) return;
    try {
      const an = ctx.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.6;
      const mute = ctx.createGain(); mute.gain.value = 0;
      an.connect(mute); mute.connect(ctx.destination);
      void ctx.resume().catch(() => {});
      const data = new Uint8Array(an.frequencyBinCount), wave = new Float32Array(an.fftSize), voiceBins = Math.round(4000 / (ctx.sampleRate / an.fftSize));
      Object.assign(meter, { ctx, an });
      const tick = () => {
        an.getByteFrequencyData(data);
        if (meter.src && ctx.state === 'running') { meter.ran++; if (!meter.heard) { an.getFloatTimeDomainData(wave); meter.heard = wave.some(v => v !== 0); } }
        const lv = liveLevels(data, voiceBins);
        for (const bars of document.querySelectorAll('.rec-lvl')) bars.querySelectorAll('i').forEach((b, i) => { (b as HTMLElement).style.transform = `scaleY(${lv[i] ?? 0.08})`; });
        meter.raf = requestAnimationFrame(tick);
      };
      meter.raf = requestAnimationFrame(tick);
    } catch { void ctx.close().catch(() => {}); } // no meter: the panel keeps still bars
  }
  /** The meter listens to this take's stream (a reopened mic is a new stream). */
  function meterTake(stream: MediaStream) {
    meter.src?.disconnect(); Object.assign(meter, { src: null, ran: 0, heard: false });
    if (meter.ctx && meter.an) try { meter.src = meter.ctx.createMediaStreamSource(stream); meter.src.connect(meter.an); } catch { meter.src = null; }
  }
  const meterSilent = () => meter.ran >= 20 && !meter.heard;
  function meterStop() { cancelAnimationFrame(meter.raf); meter.src?.disconnect(); void meter.ctx?.close().catch(() => {}); Object.assign(meter, { ctx: null, raf: 0, an: null, src: null }); }
  const stopTracks = (s: MediaStream) => { for (const tr of s.getTracks()) tr.stop(); };
  /** True once the track is live and unmuted; false when it ended. Still muted after LIVE_WAIT_MS: true, the silence check decides. */
  function settled(tr: MediaStreamTrack): Promise<boolean> {
    if (tr.readyState === 'ended') return Promise.resolve(false);
    if (!tr.muted) return Promise.resolve(true);
    return new Promise(res => {
      const done = () => { clearTimeout(tm); tr.removeEventListener('unmute', done); tr.removeEventListener('ended', done); res(tr.readyState !== 'ended'); };
      const tm = setTimeout(done, LIVE_WAIT_MS);
      tr.addEventListener('unmute', done); tr.addEventListener('ended', done);
    });
  }
  /** A live microphone stream, asked twice at most (the first track may end on the Bluetooth switch). */
  async function openMic(): Promise<MediaStream | 'denied' | 'gone'> {
    for (let i = 0; i < 2; i++) {
      let s: MediaStream;
      mic('ask', `#${i + 1}`);
      try { s = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { mic('refused', String((e as Error)?.name ?? e)); return 'denied'; }
      const tr = s.getAudioTracks()[0];
      mic('got', trackInfo(tr)); if (tr) watch(tr);
      const live = !!tr && await settled(tr);
      mic(live ? 'live' : 'gone', trackInfo(tr));
      if (live) return s;
      stopTracks(s);
    }
    return 'gone';
  }
  /** Records one take of `stream`; its end (Stop, or the track ending) keeps it if it holds sound, then reopens the mic or finishes. */
  function startTake(stream: MediaStream): boolean {
    const want = recMime(m => MediaRecorder.isTypeSupported(m));
    let mr: MediaRecorder;
    try { mr = new MediaRecorder(stream, { ...(want ? { mimeType: want } : {}), audioBitsPerSecond: REC_BITS }); } catch { return false; }
    const chunks: Blob[] = [], tr = stream.getAudioTracks()[0], cut = () => { if (mr.state !== 'inactive') mr.stop(); };
    meterTake(stream);
    mr.ondataavailable = (e: BlobEvent) => { if (e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
      tr?.removeEventListener('ended', cut); stopTracks(stream);
      const type = baseMime(mr.mimeType || want) || 'audio/webm', ms = Date.now() - t0;
      const why = ms < MIN_TAKE_MS ? 'short' : !chunks.length ? 'empty' : meterSilent() ? 'silent' : '';
      if (!why) rec.takes.push(new File(chunks, recName(new Date(t0), type), { type }));
      mic('take', `${why ? 'dropped ' + why : 'kept'} ${ms}ms ${chunks.reduce((n, c) => n + c.size, 0)}B frames=${meter.ran} heard=${meter.heard ? 1 : 0} by=${rec.stopping ? 'stop' : 'track'}`);
      Object.assign(rec, { mr: null, stream: null });
      if (rec.stopping || rec.restarts >= MAX_RESTARTS) finish();
      else { rec.restarts++; render(); void reopen(); }
    };
    tr?.addEventListener('ended', cut);
    mr.onerror = (e: Event) => mic('recorder error', String((e as ErrorEvent).error?.name ?? ''));
    mr.start(1000);
    mic('start', `${mr.mimeType || want} ctx=${meter.ctx?.state ?? 'none'}`);
    const t0 = Date.now();
    Object.assign(rec, { mr, stream }, rec.takes.length || rec.restarts ? {} : { start: t0 });
    return true;
  }
  async function reopen() {
    mic('reopen', `#${rec.restarts}`);
    const s = await openMic();
    if (typeof s !== 'string' && !rec.stopping && startTake(s)) { render(); return; }
    if (typeof s !== 'string') stopTracks(s);
    finish();
  }
  /** The recording is over: its takes go to the draft; none (and not cancelled): the error line, the waiting send is dropped. */
  function finish(err: 'rec_unavailable' | 'rec_denied' | 'rec_unsupported' = 'rec_unavailable') {
    const { key, space, takes, cancel } = rec;
    mic('end', `takes=${takes.length}${cancel ? ' cancelled' : takes.length ? '' : ' ' + err}`);
    navigator.mediaDevices?.removeEventListener?.('devicechange', devices);
    meterStop(); clearInterval(rec.timer);
    Object.assign(rec, { on: false, key: '', space: '', mr: null, stream: null, start: 0, timer: 0, cancel: false, stopping: false, restarts: 0, takes: [] });
    if (takes.length && !cancel) { addFiles(key, space, takes); return; }
    if (cancel) sendReady(); else { dropSend(key); S.err = t(err); }
    render();
  }
  async function recStart(key: string, space: string) {
    if (rec.on) return;
    tap = Date.now(); mic('tap');
    navigator.mediaDevices?.addEventListener?.('devicechange', devices);
    Object.assign(rec, { on: true, key, space, start: Date.now(), cancel: false, stopping: false, restarts: 0, takes: [] });
    render();
    const s = await openMic();
    // The meter's context only once the mic is live: made at the tap, it put iOS in playback before the mic and a
    // Bluetooth headset switched twice (trace in a car: 4.8 s to get the mic). Made now, iOS may keep it suspended: the
    // bars stay still and the silent check gives no verdict (the take is kept).
    let ctx: AudioContext | null = null;
    if (typeof s !== 'string') {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      try { ctx = AC ? new AC() : null; } catch { ctx = null; }
      mic('ctx', ctx?.state ?? 'none');
      if (ctx) { const c = ctx; c.onstatechange = () => mic('ctx', c.state); }
    }
    meterStart(ctx);
    if (s === 'denied' || s === 'gone') { finish(s === 'denied' ? 'rec_denied' : 'rec_unavailable'); return; }
    if (rec.stopping) { stopTracks(s); finish(); return; }
    if (!startTake(s)) { stopTracks(s); finish('rec_unsupported'); return; }
    rec.timer = window.setInterval(() => {
      const ms = Date.now() - rec.start;
      for (const el of document.querySelectorAll('.rec-time')) el.textContent = fmtDur(ms / 1000);
      if (ms >= REC_MAX_MS) recStop(false);
    }, 250);
    render();
  }
  function recStop(cancel: boolean) {
    if (!rec.on) return;
    rec.stopping = true; if (cancel) rec.cancel = true;
    if (rec.mr && rec.mr.state !== 'inactive') rec.mr.stop();
  }
  return { rec, recStart, recStop };
}
