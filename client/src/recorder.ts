// Audio recorder of the composer (MediaRecorder). Its own file since the modules refactor: main.ts' composer reads
// `rec` (recording here or not, its start) and calls `recStart` / `recStop`.
import type { UiKit } from './modules.ts';
import { baseMime, recMime, recName, fmtDur, liveLevels, REC_MAX_MS, REC_BITS } from './audio.ts';

/** The part of main.ts' app state the recorder writes. */
export interface RecorderShared { err: string }
export interface RecorderDeps {
  /** Adds files to the pending attachments of a draft (same path as a dropped file). */
  addFiles(key: string, space: string, list: File[]): void;
  /** A send that waited for the recording goes now. */
  sendReady(): void;
}

export function recorder(k: UiKit, S: RecorderShared, d: RecorderDeps) {
  const { t, render } = k;
  const { addFiles, sendReady } = d;
  // ---------------------------------------------------------------- audio: recorder
  // MediaRecorder (native, no dependency). The recording belongs to one composer (draft key); Stop turns it into a
  // pending attachment of that draft (same upload path as a dropped file), Cancel drops it. The microphone is released
  // as soon as the recording ends. Auto stop at REC_MAX_MS.
  const rec = { key: '', space: '', mr: null as MediaRecorder | null, stream: null as MediaStream | null, chunks: [] as Blob[], start: 0, timer: 0, cancel: false };
  // Live level meter (Web Audio AnalyserNode, no dependency): its bars (`.rec-lvl i` of the recording panel) are set
  // in place each frame, no render. The AudioContext is made inside the tap (iOS keeps one made later suspended), and
  // the analyser goes to the output through a gain at 0: Safari runs no node that does not reach `destination`.
  const meter = { ctx: null as AudioContext | null, raf: 0 };
  function meterStart(ctx: AudioContext | null, stream: MediaStream) {
    if (!ctx) return;
    try {
      const an = ctx.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.6;
      const mute = ctx.createGain(); mute.gain.value = 0;
      ctx.createMediaStreamSource(stream).connect(an); an.connect(mute); mute.connect(ctx.destination);
      void ctx.resume().catch(() => {});
      const data = new Uint8Array(an.frequencyBinCount), voiceBins = Math.round(4000 / (ctx.sampleRate / an.fftSize));
      meter.ctx = ctx;
      const tick = () => {
        an.getByteFrequencyData(data);
        const lv = liveLevels(data, voiceBins);
        for (const bars of document.querySelectorAll('.rec-lvl')) bars.querySelectorAll('i').forEach((b, i) => { (b as HTMLElement).style.transform = `scaleY(${lv[i] ?? 0.08})`; });
        meter.raf = requestAnimationFrame(tick);
      };
      meter.raf = requestAnimationFrame(tick);
    } catch { void ctx.close().catch(() => {}); } // no meter: the panel keeps still bars
  }
  function meterStop() { cancelAnimationFrame(meter.raf); void meter.ctx?.close().catch(() => {}); Object.assign(meter, { ctx: null, raf: 0 }); }
  async function recStart(key: string, space: string) {
    if (rec.mr) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext | null = null;
    try { ctx = AC ? new AC() : null; } catch { ctx = null; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { void ctx?.close().catch(() => {}); S.err = t('rec_denied'); render(); return; }
    const want = recMime(m => MediaRecorder.isTypeSupported(m));
    let mr: MediaRecorder;
    try { mr = new MediaRecorder(stream, { ...(want ? { mimeType: want } : {}), audioBitsPerSecond: REC_BITS }); }
    catch { for (const tr of stream.getTracks()) tr.stop(); void ctx?.close().catch(() => {}); S.err = t('rec_unsupported'); render(); return; }
    Object.assign(rec, { key, space, mr, stream, chunks: [], start: Date.now(), cancel: false });
    mr.ondataavailable = (e: BlobEvent) => { if (e.data.size) rec.chunks.push(e.data); };
    mr.onstop = () => {
      const type = baseMime(mr.mimeType || want) || 'audio/webm', chunks = rec.chunks, keep = !rec.cancel;
      for (const tr of rec.stream?.getTracks() ?? []) tr.stop();
      meterStop();
      clearInterval(rec.timer);
      Object.assign(rec, { key: '', space: '', mr: null, stream: null, chunks: [], timer: 0 });
      if (keep && chunks.length) addFiles(key, space, [new File(chunks, recName(new Date(), type), { type })]); else { sendReady(); render(); }
    };
    mr.start(1000);
    meterStart(ctx, stream);
    rec.timer = window.setInterval(() => {
      const ms = Date.now() - rec.start;
      for (const el of document.querySelectorAll('.rec-time')) el.textContent = fmtDur(ms / 1000);
      if (ms >= REC_MAX_MS) recStop(false);
    }, 250);
    render();
  }
  function recStop(cancel: boolean) { if (rec.mr && rec.mr.state !== 'inactive') { rec.cancel = cancel; rec.mr.stop(); } }
  return { rec, recStart, recStop };
}
