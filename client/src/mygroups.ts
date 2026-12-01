// Personal groups of spaces in the sidebar (protocol/spacegroups.ts): where each space goes and what a folded group
// counts. DOM-free, tested in client/test/mygroups.test.ts; drawn by client/src/mygroupsview.ts.
import { cleanOrder, groupKey, spaceKey, type SpaceGroup } from '../../protocol/spacegroups.ts';

const byName = (a: { name: string; key: string }, b: { name: string; key: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.key.localeCompare(b.key);

/** What the sidebar lays out: my groups and the top-level order (protocol/spacegroups.ts SpaceGroups). */
export interface Lay { groups: SpaceGroup[]; order: string[] }
export type BarEntry<S> = { key: string; space: S } | { key: string; group: SpaceGroup; spaces: S[] };

/**
 * The sidebar's top level, one mixed list of spaces and groups in my order (`order`); what it does not name goes after,
 * by name (spaces and groups mixed). Inside a group, its spaces in its own order, muted ones last (grayed, never
 * counted). A muted space at the top level goes to `muted` (the folded block at the bottom), in the same order. A group
 * holding none of my spaces (all left since) is not drawn. `keys` = the whole order the next move starts from: `order`
 * as stored (spaces left or muted keep their place), then the unplaced entries by name.
 */
export function barLayout<S extends { id: string; name: string }>(lay: Lay, spaces: readonly S[], muted: ReadonlySet<string>):
  { top: BarEntry<S>[]; muted: S[]; keys: string[] } {
  const byId = new Map(spaces.map(s => [s.id, s])), placed = new Set<string>();
  const entries = new Map<string, BarEntry<S> & { name: string }>();
  for (const group of lay.groups) {
    const mine = group.spaces.filter(id => byId.has(id) && !placed.has(id)).map(id => byId.get(id)!);
    if (!mine.length) continue;
    mine.forEach(s => placed.add(s.id));
    entries.set(groupKey(group.id), { key: groupKey(group.id), name: group.name, group, spaces: [...mine.filter(s => !muted.has(s.id)), ...mine.filter(s => muted.has(s.id))] });
  }
  for (const s of spaces) if (!placed.has(s.id)) entries.set(spaceKey(s.id), { key: spaceKey(s.id), name: s.name, space: s });
  const inOrder = new Set(lay.order);
  const keys = [...lay.order, ...[...entries.values()].filter(e => !inOrder.has(e.key)).sort(byName).map(e => e.key)];
  const all = keys.filter(k => entries.has(k)).map(k => entries.get(k)!);
  const isMuted = (e: BarEntry<S>) => 'space' in e && muted.has(e.space.id);
  return { top: all.filter(e => !isMuted(e)).map(({ name: _, ...e }) => e as BarEntry<S>), muted: all.filter(isMuted).map(e => (e as { space: S }).space), keys };
}

/** Where a dragged entry lands: in group `into` (null = the top level), before or after `ref` (null = at the end). */
export interface Drop { into: string | null; ref: string | null; after: boolean }

/**
 * `key` (`s:<space>` or `g:<group>`) moved to `to`, from `keys` (barLayout: the whole order on screen). A space dropped
 * in a group leaves its old one (an emptied group is gone); a group never goes into another one (one level). The order
 * that comes out names every entry on screen: once I moved one, the list stays as I see it.
 */
export function moveEntry(lay: Lay, keys: readonly string[], key: string, to: Drop): Lay {
  const id = key.slice(2), space = key.startsWith('s:');
  if (key === to.ref || (!space && to.into) || (to.into && !lay.groups.some(g => g.id === to.into))) return lay;
  const at = (list: string[], ref: string | null) => { const i = ref === null ? -1 : list.indexOf(ref); return i < 0 ? list.length : i + (to.after ? 1 : 0); };
  let groups = space ? lay.groups.map(g => g.spaces.includes(id) ? { ...g, spaces: g.spaces.filter(s => s !== id) } : g) : [...lay.groups];
  const order = keys.filter(k => k !== key);
  if (to.into) groups = groups.map(g => { if (g.id !== to.into) return g; const sp = [...g.spaces]; sp.splice(at(sp, to.ref?.slice(2) ?? null), 0, id); return { ...g, spaces: sp }; });
  else order.splice(at(order, to.ref), 0, key);
  groups = groups.filter(g => g.spaces.length);
  return { groups, order: cleanOrder(order, groups) ?? lay.order };
}

/**
 * The order after a menu edit of the groups (`next`, from protocol/spacegroups.ts): a new group takes the place of the
 * space it was made from, a space taken out of its group comes right after it, a dissolved group leaves its spaces where
 * it was. Then cleaned (a space now in a group, a group gone, leave the order).
 */
export function orderAfter(lay: Lay, next: readonly SpaceGroup[]): string[] {
  const before = new Map(lay.groups.map(g => [g.id, g])), now = new Map(next.map(g => [g.id, g]));
  const order = [...lay.order];
  const put = (k: string, at: string, replace: boolean) => { const i = order.indexOf(at); if (i >= 0 && !order.includes(k)) order.splice(replace ? i : i + 1, replace ? 1 : 0, k); };
  for (const g of next) if (!before.has(g.id)) for (const s of g.spaces) put(groupKey(g.id), spaceKey(s), true);
  for (const [gid, g] of before) {
    const n = now.get(gid);
    for (const s of [...g.spaces].reverse()) if (!n?.spaces.includes(s) && !next.some(x => x.spaces.includes(s))) put(spaceKey(s), groupKey(gid), false);
  }
  return cleanOrder(order, next) ?? [];
}

/** Badges of a folded group: the sum of its spaces' Your turn and Lounge unread counters, muted spaces left out. */
export function groupBadges(spaces: readonly { id: string }[], muted: ReadonlySet<string>, counts: (space: string) => { you: number; calm: number }) {
  let you = 0, calm = 0;
  for (const s of spaces) if (!muted.has(s.id)) { const c = counts(s.id); you += c.you; calm += c.calm; }
  return { you, calm };
}

/** Unfolded: I opened it, or it holds the space on screen (never hide where I am). */
export const groupUnfolded = (open: ReadonlySet<string>, g: { group: SpaceGroup; spaces: readonly { id: string }[] }, here: string | null) =>
  open.has(g.group.id) || (!!here && g.spaces.some(s => s.id === here));

/** A new group id (protocol GROUP_ID_RE): 10 base-36 characters from `rand` (crypto in the app). */
export function groupId(rand: (n: number) => Uint8Array): string {
  return [...rand(10)].map(b => (b % 36).toString(36)).join('');
}
