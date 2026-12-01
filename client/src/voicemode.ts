// Voice mode of the composer (leads), DOM-free part: which agent audio notes of the conversation are played after my
// post. Only the agent's own voice is played (one voice, the agent's); a reply without an audio
// note stays silent, its text is never read by the OS voice (speechSynthesis is not used any more), nor is any other
// text (the « 🎙️ "…" » transcript line included). The view (client/src/voicemodeview.ts) plays what `followStep`
// returns, one note at a time.
//
// Anchor: the messages already in the conversation when MY message lands. Message ids are not compared (an agent's
// id may sort before mine): an agent message is followed when it was not there at the anchor, so an old message edited
// later says nothing.

export type VmItem = { kind: 'audio'; fid: string };
export interface VmFollow { armed: boolean; known: Set<string>; played: Set<string> }
export const newFollow = (): VmFollow => ({ armed: false, known: new Set(), played: new Set() });

/** My message landed: follow the agent messages that come after it (`ids`: the messages there now, mine included). */
export function arm(f: VmFollow, ids: Iterable<string>) {
  Object.assign(f, { armed: true, known: new Set(ids), played: new Set() });
}
/** Barge-in or mode off: nothing more of this reply is played. */
export function disarm(f: VmFollow) { f.armed = false; }

/** An agent message (created or updated) with its audio files: the notes to play now, each one once. Its text is
 *  never read. */
export function followStep(f: VmFollow, m: { id: string; audio: string[] }): VmItem[] {
  if (!f.armed || f.known.has(m.id)) return [];
  const fresh = m.audio.filter(fid => !f.played.has(fid));
  fresh.forEach(fid => f.played.add(fid));
  return fresh.map(fid => ({ kind: 'audio', fid }));
}

/** A recording made in the app (`recName` of client/src/audio.ts; the plugin's RECORDING_RE gives it VOICE_HINT):
 *  sending one turns the voice mode on. A dropped mp3 is not a voice. */
export const sentVoice = (files: { name: string }[] | undefined) => (files ?? []).some(f => RECORDING_RE.test(f.name));
const RECORDING_RE = /^audio-\d{4}-\d{2}-\d{2}-\d{4}\.(?:webm|m4a|ogg|mp3|wav|audio)$/;
