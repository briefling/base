// Personal groups of spaces in the sidebar (hub/src/spacegroups.ts, client/src/spacegroupsview.ts): display only, one
// level, each person their own, the same on all their devices (stored on the hub, sent back to their connections only).
// A space sits in one group at most; a group without spaces is gone. A group's icon comes from the space icon list
// (protocol/spaceicon.ts), never an image. Pure rules, shared by the hub (which checks every list it stores) and the
// client (which edits them); tested in client/test/mygroups.test.ts and hub/test/spacegroups.test.ts.
import { SPACE_ID_RE } from './frames.ts';
import { isSpaceIconName } from './spaceicon.ts';

export interface SpaceGroup { id: string; name: string; icon?: string; spaces: string[] }
/**
 * A person's groups, the order of the sidebar's top level and the client clock of the edit that wrote them (`at`
 * guard: an older list never wins). `order` mixes spaces and groups, as `s:<space>` / `g:<group>` (a group id may equal
 * a space id); what it does not name goes after it, by name. Inside a group, the order is its `spaces`.
 */
export interface SpaceGroups { groups: SpaceGroup[]; order?: string[]; at: number }

export const MAX_GROUPS = 30;
export const GROUP_NAME_MAX = 40;
/** Spaces in all the groups together (a person sees MAX_SPACES at once; room for the ones they left). */
export const GROUPED_MAX = 200;
export const GROUP_ID_RE = /^[a-z0-9]{1,16}$/;
/** Entries of the top-level order: every group, and the spaces a person may still have at the top level. */
export const ORDER_MAX = MAX_GROUPS + GROUPED_MAX;

/** The top-level order key of a space / a group. */
export const spaceKey = (id: string) => `s:${id}`;
export const groupKey = (id: string) => `g:${id}`;

/** The name as stored: trimmed, inner runs of blanks as one space; '' when nothing is left. */
export const groupName = (x: string) => x.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();

/**
 * A list as sent by a client, checked: null when malformed (not a list, too many groups, a bad id twice, a name empty
 * or too long, an icon off the list, a bad space id, too many spaces). Repairs what a race may produce, silently: a
 * space in two groups stays in the first, a space twice in one group once, an empty group is dropped.
 */
export function cleanGroups(x: unknown): SpaceGroup[] | null {
  if (!Array.isArray(x) || x.length > MAX_GROUPS) return null;
  const ids = new Set<string>(), seen = new Set<string>(), out: SpaceGroup[] = [];
  let total = 0;
  for (const g of x) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !GROUP_ID_RE.test(g.id) || ids.has(g.id)) return null;
    if (typeof g.name !== 'string') return null;
    const name = groupName(g.name);
    if (!name || [...name].length > GROUP_NAME_MAX) return null;
    if (g.icon !== undefined && !isSpaceIconName(g.icon)) return null;
    if (!Array.isArray(g.spaces) || g.spaces.some((s: unknown) => typeof s !== 'string' || !SPACE_ID_RE.test(s))) return null;
    total += g.spaces.length;
    if (total > GROUPED_MAX) return null;
    ids.add(g.id);
    const spaces = (g.spaces as string[]).filter(s => !seen.has(s) && (seen.add(s), true));
    if (spaces.length) out.push({ id: g.id, name, ...(g.icon && g.icon !== 'folder' ? { icon: g.icon } : {}), spaces });
  }
  return out;
}

/**
 * A top-level order as sent by a client, checked against its (already clean) groups: null when malformed (not a list,
 * too long, an entry that is not `s:<space id>` or `g:<group id>`). Repairs what a race may produce, silently: an entry
 * twice stays once, a group that no longer exists and a space that sits in a group are dropped.
 */
export function cleanOrder(x: unknown, groups: readonly SpaceGroup[]): string[] | null {
  if (!Array.isArray(x) || x.length > ORDER_MAX) return null;
  const gids = new Set(groups.map(g => g.id)), grouped = new Set(groups.flatMap(g => g.spaces)), seen = new Set<string>(), out: string[] = [];
  for (const e of x) {
    if (typeof e !== 'string') return null;
    const id = e.slice(2);
    if (e.startsWith('s:') ? !SPACE_ID_RE.test(id) : !e.startsWith('g:') || !GROUP_ID_RE.test(id)) return null;
    if (seen.has(e) || (e[0] === 'g' ? !gids.has(id) : grouped.has(id))) continue;
    seen.add(e); out.push(e);
  }
  return out;
}

/** The group holding `space`, if any. */
export const groupOf = (gs: readonly SpaceGroup[], space: string) => gs.find(g => g.spaces.includes(space));

const without = (gs: readonly SpaceGroup[], space: string) =>
  gs.map(g => g.spaces.includes(space) ? { ...g, spaces: g.spaces.filter(s => s !== space) } : g).filter(g => g.spaces.length);

/** `space` moved into group `id` (out of the one it was in; an emptied group is gone). Unknown id: unchanged. */
export function putInGroup(gs: readonly SpaceGroup[], space: string, id: string): SpaceGroup[] {
  if (!gs.some(g => g.id === id) || groupOf(gs, space)?.id === id) return [...gs];
  return without(gs, space).map(g => g.id === id ? { ...g, spaces: [...g.spaces, space] } : g);
}

/** A new group named `name` holding `space` (taken out of its old group). An empty name: unchanged. */
export function newGroup(gs: readonly SpaceGroup[], id: string, name: string, space: string): SpaceGroup[] {
  const n = groupName(name);
  if (!n || gs.some(g => g.id === id)) return [...gs];
  return [...without(gs, space), { id, name: [...n].slice(0, GROUP_NAME_MAX).join(''), spaces: [space] }];
}

/** `space` back at the top level (its group gone if it was the last one). */
export const outOfGroup = (gs: readonly SpaceGroup[], space: string): SpaceGroup[] => without(gs, space);

export function renameGroup(gs: readonly SpaceGroup[], id: string, name: string): SpaceGroup[] {
  const n = groupName(name);
  return n ? gs.map(g => g.id === id ? { ...g, name: [...n].slice(0, GROUP_NAME_MAX).join('') } : g) : [...gs];
}

/** The group's icon ('' or 'folder' = the default one). */
export function iconGroup(gs: readonly SpaceGroup[], id: string, icon: string): SpaceGroup[] {
  return gs.map(g => {
    if (g.id !== id) return g;
    const { icon: _, ...rest } = g;
    return icon && icon !== 'folder' && isSpaceIconName(icon) ? { ...rest, icon } : rest;
  });
}

/** The group gone, its spaces back at the top level. */
export const dissolveGroup = (gs: readonly SpaceGroup[], id: string): SpaceGroup[] => gs.filter(g => g.id !== id);
