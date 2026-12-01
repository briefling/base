// Person card (click on an author's avatar or name, a presence row, the « X is working » line, an @ chip): where that
// person is, from the conversations this tab already holds. 100 % client: `owner` (agent in charge), `working`
// (agents active right now), `author` (opener), `people` (humans who wrote), `mentioned` (humans @mentioned). Not
// covered (not stored): a human who only read, an agent that posted where it was not in charge.
// DOM-free, tested in client/test/personcard.test.ts; laid out by client/src/personcardview.ts.
import type { PublicThread } from '../../protocol/frames.ts';

export type PersonKind = 'agent' | 'human';
export interface Who { id: string; kind: PersonKind }

/** Rows per section of the card. */
export const CARD_MAX = 5;
/** « Recent » = finished at most this long ago (by last activity). */
export const RECENT_MS = 14 * 86_400_000;

/** `f` concerns `p`: an agent in charge or active there, or an opener; a human who opened, wrote or was @mentioned. */
export const involves = (f: PublicThread, p: Who): boolean => p.kind === 'agent'
  ? f.owner === p.id || !!f.working?.includes(p.id) || (f.author === p.id && !!f.authorAgent)
  : (f.author === p.id && !f.authorAgent) || !!f.people?.includes(p.id) || !!f.mentioned?.includes(p.id);

export interface PlacesOpts {
  /** Space the card was opened from: its conversations come first. */
  space: string;
  now: number;
  /** Finished as shown (done or archived, recents.ts `finishedMark`). */
  finished(f: PublicThread): boolean;
  /** The agent is running a turn there right now (as shown). */
  running(f: PublicThread): boolean;
}

export interface Places {
  /** Agent only: conversations where it is at work right now, current space first then the latest. */
  working: PublicThread[];
  /** Not finished, current space first, then by last activity (at most CARD_MAX). */
  open: PublicThread[];
  /** Finished within RECENT_MS, same order (at most CARD_MAX). */
  recent: PublicThread[];
}

/** Where `p` is, among `all` (the General room left out: everyone is in it). */
export function places(all: Iterable<PublicThread>, p: Who, o: PlacesOpts): Places {
  const order = (a: PublicThread, b: PublicThread) =>
    Number(a.space !== o.space) - Number(b.space !== o.space) || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const mine = [...all].filter(f => !f.general && involves(f, p)).sort(order);
  const working = p.kind === 'agent' ? mine.filter(f => o.running(f) && (f.owner === p.id || !!f.working?.includes(p.id))) : [];
  const open = mine.filter(f => !o.finished(f)).slice(0, CARD_MAX);
  const recent = mine.filter(f => o.finished(f) && o.now - f.updatedAt <= RECENT_MS).slice(0, CARD_MAX);
  return { working, open, recent };
}
