// Agents' documents (plan « Documents des agents »): a Markdown or HTML document an agent writes in a conversation, like
// the artefacts of other chat apps. A correction adds a VERSION to the same document (the earlier ones stay readable);
// the conversation shows one document card (`Message.doc`), updated in place at each version. No human edit in v1:
// members read, copy, download. Records in the hub (hub/src/documents.ts, generic space items, kind DOC), the text of
// each version in the files store (S3 under `f/<space>/doc/`), never in the table (DynamoDB items stop at 400 KB).
// Pure: hub, client and tests.

export const DOC_FORMATS = ['md', 'html'] as const;
export type DocFormat = typeof DOC_FORMATS[number];
/** Text of one version, UTF-8 bytes: the write goes in one WebSocket frame (API Gateway refuses > 128 KB, and JSON
 *  escaping of quotes, newlines or non-ASCII characters inflates the text on the way). */
export const DOC_MAX_BYTES = 64 * 1024;
/** The same text as it travels, JSON-escaped (quotes, backslashes, newlines and control characters grow): the read
 *  answer carries it with the version list, so it must stay well below the 128 KB of a frame. */
export const DOC_MAX_WIRE = 100_000;
export const DOC_TITLE_MAX = 120;
/** Versions per document: past it, the agent starts a new document (the record lists them all). */
export const DOC_MAX_VERSIONS = 50;

/** One version as listed: its number (1, 2, …), when, which agent, its size in bytes, its title and format then. */
export interface DocVersion { n: number; at: number; by: string; size: number; title: string; format: DocFormat }
/** The document as members see it: the latest title and format, every version (oldest first). */
export interface DocInfo { id: string; thread: string; title: string; format: DocFormat; at: number; by: string; versions: DocVersion[] }
/** The card in the conversation (`Message.doc`, type 'document'): the document's latest version. */
export interface DocCard { id: string; title: string; format: DocFormat; version: number; size: number }

export const docFormat = (x: unknown): DocFormat | null => (DOC_FORMATS as readonly unknown[]).includes(x) ? x as DocFormat : null;

/** The title as stored: one line, control characters dropped, spaces folded, trimmed; null = empty or too long. */
export function docTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return t && t.length <= DOC_TITLE_MAX ? t : null;
}

/** UTF-8 size of a version's text: null = not a string or blank; above DOC_MAX_BYTES = too big (a string longer than
 *  DOC_MAX_BYTES code units is too big whatever its characters, so it is never encoded). */
export function docSize(text: unknown): number | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  return text.length > DOC_MAX_BYTES ? text.length : new TextEncoder().encode(text).length;
}

/** Within both limits: DOC_MAX_BYTES of UTF-8 and DOC_MAX_WIRE once JSON-escaped. */
export const docFits = (text: string, size: number) => size <= DOC_MAX_BYTES && new TextEncoder().encode(JSON.stringify(text)).length - 2 <= DOC_MAX_WIRE;
