// Export of a space (Settings › Export, its leads): a zip made on demand by a background job (hub/src/export.ts), kept
// EXPORT_KEEP_MS on the files store and downloaded through a link valid EXPORT_LINK_S. Purpose:
// give their data back to whoever leaves, in open formats (Markdown + the raw JSON, skills as SKILL.md folders).
// Never in it: secrets, TOTP seeds, mail exchanges, the memory agent's hidden conversations.

/** What the lead checks: project memory, skills, conversations, their attachments (needs conversations). */
export type ExportPart = 'memory' | 'skills' | 'threads' | 'files';
export const EXPORT_PARTS: readonly ExportPart[] = ['memory', 'skills', 'threads', 'files'];
export type ExportState = 'running' | 'ready' | 'failed';

/** One export as the lead sees it. `skipped`: attachments left out (missing object, size or time budget reached). */
export interface ExportInfo {
  id: string; space: string; by: string; at: number; parts: ExportPart[]; state: ExportState;
  size?: number; threads?: number; files?: number; skipped?: number; done?: number; error?: string;
}

export const EXPORT_LINK_S = 15 * 60;              // download link validity (15 min)
export const EXPORT_KEEP_MS = 24 * 3_600_000;      // zip kept a day, then deleted (bucket lifecycle on the team hub)
export const EXPORT_LIST_MAX = 5;                  // exports kept per space (older ones dropped with their zip)
export const EXPORT_RUN_MS = 16 * 60_000;          // a « running » export older than this died (Lambda max 15 min)

/** The parts asked, deduplicated in EXPORT_PARTS order; null if none or unknown. `files` alone brings `threads`. */
export function exportPartsIn(x: unknown): ExportPart[] | null {
  if (!Array.isArray(x) || !x.length || x.length > EXPORT_PARTS.length || !x.every(p => (EXPORT_PARTS as readonly unknown[]).includes(p))) return null;
  const want = new Set<ExportPart>(x as ExportPart[]);
  if (want.has('files')) want.add('threads'); // an attachment is linked from its conversation's page
  return EXPORT_PARTS.filter(p => want.has(p));
}

/** Download name of the zip: `<space>-export-<yyyy-mm-dd>.zip`. */
export const exportFileName = (space: string, at: number) => `${space}-export-${new Date(at).toISOString().slice(0, 10)}.zip`;
