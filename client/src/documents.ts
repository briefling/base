// Agents' documents, client rules (protocol/documents.ts; view in client/src/documentsview.ts): the file name of a
// download, the version a pane shows, the cache key of a version's text. DOM-free, tested in client/test/documents.test.ts.
import type { DocFormat } from '../../protocol/documents.ts';

/** Name of a downloaded version: the title as a plain slug (letters, digits, dashes; accents dropped), `-v<n>`, the
 *  format's extension. Never a path nor a hidden file: `document` when nothing is left of the title. */
export function docFileName(title: string, format: DocFormat, n: number): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return `${slug || 'document'}-v${n}.${format}`;
}

/** MIME type of a download (the browser saves it, never renders it: HTML stays a file, like the attachments). */
export const docMime = (format: DocFormat) => format === 'md' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8';

/** Version the pane shows: the one picked, while it exists (1..latest), else the latest (the card's). */
export const shownVersion = (picked: number | null, latest: number) => picked && picked >= 1 && picked <= latest ? picked : latest;

export const docKey = (doc: string, n: number) => `${doc}:${n}`;
