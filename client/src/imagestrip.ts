// Image strip: images that follow each other in a conversation show in one horizontal band. The plugin posts each
// `MEDIA:` of a turn as its own message, so five screenshots used to stack as five messages; the client folds a run of
// image-only messages of the same author (grouped under one header) into the first one. DOM-free, tested in
// client/test/imagestrip.test.ts; the band itself is `filesEl` (client/src/composerview.ts).
import { INLINE_IMAGE_MIME, type FileRef, type Message } from '../../protocol/frames.ts';

const isImg = (f: FileRef) => INLINE_IMAGE_MIME.includes(f.mime);
/** Carries only images (one at least): no other file, not deleted, not a card. */
const imagesOnly = (m: Message) => m.type === 'text' && !m.deleted && !!m.files?.length && m.files.every(isImg);
/** Nothing else to show than its images: no text, no quote, no link to a topic. */
const bare = (m: Message) => imagesOnly(m) && !m.text.trim() && !m.replyTo && !m.subtopic && !m.origin && !m.ci;

export interface StripRuns {
  /** Head message id → every image of the run, head's first, in display order (the viewer walks them the same way). */
  heads: Map<string, FileRef[]>;
  /** Messages folded into a head: not rendered. */
  hidden: Set<string>;
}

/** Runs of `msgs` (display order). `follows(i)`: message i shows grouped under the one before it (same author, close
 *  enough) and may be folded (the caller says no when it has reactions). A head is any message whose files are all
 *  images; a follower is an image-only message with nothing else. Notices in between neither break nor join a run;
 *  a null item (not a message) breaks it. */
export function imageRuns(msgs: readonly (Message | null)[], follows: (i: number) => boolean): StripRuns {
  const heads = new Map<string, FileRef[]>(), hidden = new Set<string>();
  let head: Message | null = null, imgs: FileRef[] = [];
  const close = () => { if (head && imgs.length > head.files!.length) heads.set(head.id, imgs); head = null; imgs = []; };
  msgs.forEach((m, i) => {
    if (!m) return close(); // an item that is not a message (a topic card in the Lounge feed) ends the run
    if (m.notice) return;
    if (head && bare(m) && follows(i)) { hidden.add(m.id); imgs.push(...m.files!); return; }
    close();
    if (imagesOnly(m)) { head = m; imgs = [...m.files!]; }
  });
  close();
  return { heads, hidden };
}

/** The band shows from 2 images; below, the usual wrapped images. */
export const STRIP_MIN = 2;
