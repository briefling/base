// « @all » (Dec 2 2026): a lead's message that writes @all rings like a nominative mention for every human it
// targets (tab alert + Web Push, even for those who muted the space). In General: every member of the space; in a
// topic or a thread: its participants only (`people`, protocol/notify.ts), who already have access to it. A non-lead's
// or an agent's @all is plain text. It never wakes agents and never opens a private conversation to anyone. « All » is
// therefore refused as a member's or an agent's name. Pure functions shared by the hub and the client
// (hub/test/everyone.test.ts).
import { nameKey } from './frames.ts';

/** The word after `@`. */
export const ALL = 'all';

const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const MENTION_RE = /@([\p{L}\p{N}_-]+)/gu; // same token as the mentions (client/src/recent.ts)

/** `text` holds @all (case and accents ignored), as its own token: @allison is not it. */
export function mentionsAll(text: string): boolean {
  for (const m of text.matchAll(MENTION_RE)) if (fold(m[1]) === ALL) return true;
  return false;
}

/** A display name or an agent id that would read as @all: refused (`bad_name`, `bad_agent`). */
export const isAllName = (name: string): boolean => nameKey(name) === ALL;

/**
 * The humans a message's @all targets: none unless its author is a lead (`lead`) and it writes @all; in General
 * (`general`) every member, elsewhere the participants (`people`) still members. The author is left in: the
 * notification rule (`messageTo`) drops them.
 */
export function everyoneTo(text: string, lead: boolean, general: boolean, members: readonly string[], people: readonly string[] | undefined): string[] {
  if (!lead || !mentionsAll(text)) return [];
  return [...new Set(general ? members : (people ?? []))].filter(p => members.includes(p));
}

/** Autocompletion: offer @all to a lead whose query after `@` is a prefix of it. */
export const offersAll = (query: string, lead: boolean): boolean => lead && ALL.startsWith(fold(query));
