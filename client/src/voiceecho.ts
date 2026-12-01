// Voice-note echo: the Hermes gateway posts the raw transcript of a voice note back as `🎙️ "…"` (its stt echo
// setting), as a message of the agent. The client shows it as a quote labelled « Transcription »; the stored message
// is left as is. Pure, no DOM: tested alone (client/test/voiceecho.test.ts).

// 🎙 (U+1F399), optional emoji variation selector, spaces, then one quoted span that is the whole rest of the body.
const ECHO = /^\s*\u{1F399}\u{FE0F}?\s*(?:"([\s\S]*)"|“([\s\S]*)”|«\s*([\s\S]*?)\s*»)\s*$/u;

/** The transcript when `text` is a whole voice-note echo, else null (text after the quote, no emoji, empty quote). */
export function voiceEcho(text: string): string | null {
  const m = ECHO.exec(text);
  const inner = m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
  return inner.trim() || null;
}
