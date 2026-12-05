// Accounts of the public platform (plan « Plateforme publique », step 1): the foundations the self-service spaces,
// the invitations by e-mail and « My agents » build on. One profile per account, USER#<sub>/PROFILE:
//   - validated: the platform admin accepted the account (a pilot request, or an account from before the platform);
//     only a validated account will create its own spaces. Absent profile = not validated.
//   - quota.spaces: how many spaces it may own; absent = unlimited (no quota row, no limit).
//   - owned: the spaces it owns, kept by Store.setSpaceOwner in the same write as `Space.owner` (never written alone).
// The owner of a space is one of its members and always one of its admins (adminsOf, router.ts); a space save can
// never drop them from the members: ownership moves first.
import type { Deps, Space } from './router.ts';
import { agentsOf, ownersOf } from './agentowners.ts';

export interface AccountQuota { spaces?: number }
export interface Profile { validated: boolean; quota?: AccountQuota; owned: number }

/** Largest quota a platform admin may set (a typo of 10 000 is refused, not stored). */
export const QUOTA_SPACES_MAX = 1000;

/** A well-formed quota (a whole number of spaces, 0 included), `{}` for unlimited; null when malformed. */
export function quotaIn(raw: unknown): AccountQuota | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.some(k => k !== 'spaces')) return null;
  const n = (raw as AccountQuota).spaces;
  if (n === undefined) return {};
  return Number.isInteger(n) && n >= 0 && n <= QUOTA_SPACES_MAX ? { spaces: n } : null;
}

/** Spaces the account may still own: Infinity without quota, 0 when not validated. */
export function spacesLeft(p: Profile | null): number {
  if (!p?.validated) return 0;
  return p.quota?.spaces === undefined ? Infinity : Math.max(0, p.quota.spaces - p.owned);
}

/** May this account create (own) one more space? */
export const canCreateSpace = (p: Profile | null): boolean => spacesLeft(p) > 0;

/** Validates (or unvalidates) an account, its quota kept unless one is given. */
export async function setValidated(deps: Pick<Deps, 'store'>, user: string, validated: boolean, quota?: AccountQuota): Promise<void> {
  const cur = await deps.store.getProfile(user);
  const q = quota ?? cur?.quota;
  await deps.store.putProfile(user, { validated, ...(q?.spaces !== undefined ? { quota: q } : {}) });
}

export type OwnerResult = 'ok' | 'missing' | 'not_member' | 'quota' | 'stale';
/** Makes `owner` the owner of the space: a member only; the quota counts only for an account that gains it. */
export async function setOwner(deps: Deps, space: string, owner: string): Promise<OwnerResult> {
  const s = await deps.store.getSpace(space);
  if (!s) return 'missing';
  if (!s.members.includes(owner)) return 'not_member';
  if (s.owner === owner) return 'ok';
  return deps.store.setSpaceOwner(space, owner, s.owner ?? null);
}

/** What `make accounts-backfill` writes: every space without an owner -> `owner` when a member (else listed, never
 *  joined for it), every account of a space without a validated profile -> validated. Idempotent. */
export function planBackfill(spaces: Space[], owner: string, profiles: Map<string, Profile | null>) {
  const owners: string[] = [], notMember: string[] = [];
  for (const s of spaces) {
    if (s.owner) continue;
    (s.members.includes(owner) ? owners : notMember).push(s.id);
  }
  const people = [...new Set(spaces.flatMap(s => s.members))].sort();
  const validate = people.filter(u => !profiles.get(u)?.validated);
  return { owners, notMember, validate, people };
}

/** The agents `make accounts-backfill` gives to its owner (« My agents », hub/src/myagents.ts): every agent an instance
 *  serves with no owner on record yet, sorted. An agent that no instance serves has no access to own. */
export function agentsToOwn(served: string[], owners: Map<string, string | null>): string[] {
  return [...new Set(served)].filter(a => !owners.get(a)).sort();
}

/** Why `who` (not a global admin) may not create a space now: 'forbidden' = account not validated, 'quota_exceeded' =
 *  as many spaces owned as its quota allows; null = allowed. The quota is checked again in the creating write. */
export function creationRefusal(p: Profile | null): 'forbidden' | 'quota_exceeded' | null {
  if (!p?.validated) return 'forbidden';
  return canCreateSpace(p) ? null : 'quota_exceeded';
}

/**
 * May `who` bring `agent` into a space? The rule for an agent with no owner on record (from before « My agents », until
 * the migration; hub/src/myagents.ts mayBring reads the record first): its owner in a space (`agentOwners`) lends it,
 * so a self-service space never pulls in someone else's agent by its name. A name no space lists yet is free (its
 * plugin joins with a link). The global admin keeps every right.
 */
export function mayAttach(spaces: Space[], who: string, agent: string): boolean {
  const listing = spaces.filter(s => agentsOf(s).includes(agent));
  return !listing.length || listing.some(s => ownersOf(s)[agent] === who);
}
