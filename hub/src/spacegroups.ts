// Personal groups of spaces in the sidebar (protocol/spacegroups.ts): display only, each person their own. Any person
// signed in, for themselves: `spacegroups.get` → `spacegroups` (theirs, `at` 0 when none), `spacegroups.set` (the
// whole list and the top-level order, checked by cleanGroups and cleanOrder, kept only when more recent than the stored
// one; a set without `order`, from a client older than the order, keeps the stored one) → `spacegroups.updated` to that
// person's connections only, never anyone else's (same as the mutes, hub/src/mute.ts). Stored USER#<sub> / SPGROUPS
// (aws.ts). Space ids are not checked against membership: the list names only what its person already knows, and a
// space they left simply no longer shows. A module without on/off, plugged in through hub/src/modules.ts.
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { cleanGroups, cleanOrder, type SpaceGroups } from '../../protocol/spacegroups.ts';
import { need, sendOne, type Deps } from './router.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
const str = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;

/** Every live connection of `who`: found through the spaces the sending connection subscribed to (a person's tabs
 *  subscribe to all their spaces), each once. */
async function connsOf(deps: Deps, who: Principal, connId: string): Promise<{ connId: string; space: string }[]> {
  const spaces = await deps.store.connSpaces(connId);
  const subs = await Promise.all(spaces.map(async s => (await deps.store.listSubs(s)).map(x => ({ ...x, space: s }))));
  const out = new Map<string, { connId: string; space: string }>();
  for (const x of subs.flat()) if (x.kind === 'human' && x.principal === who.id && !out.has(x.connId)) out.set(x.connId, { connId: x.connId, space: x.space });
  if (!out.has(connId)) out.set(connId, { connId, space: '' }); // the sender, even before its first subscribe
  return [...out.values()];
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply, connId: string) {
  need(f.type === 'spacegroups.get' || f.type === 'spacegroups.set', 'unknown_type');
  need(who.kind === 'human', 'forbidden');
  if (f.type === 'spacegroups.get') {
    need(str(f.client_id, 64));
    const g = await deps.store.getSpaceGroups(who.id);
    await reply({ v: 2, type: 'spacegroups', client_id: f.client_id, groups: g?.groups ?? [], order: g?.order ?? [], at: g?.at ?? 0 });
    return;
  }
  need(Number.isSafeInteger(f.at) && f.at > 0);
  const groups = cleanGroups(f.groups);
  need(!!groups, 'bad_groups');
  const order = cleanOrder(f.order === undefined ? (await deps.store.getSpaceGroups(who.id))?.order ?? [] : f.order, groups!);
  need(!!order, 'bad_groups');
  const g: SpaceGroups = { groups: groups!, order: order!, at: f.at };
  if (!(await deps.store.putSpaceGroups(who.id, g))) return; // older than the stored list: dropped
  const ev: HubFrame = { v: 2, type: 'event', event: 'spacegroups.updated', data: g };
  for (const c of await connsOf(deps, who, connId))
    if ((await sendOne(deps, c.connId, ev)) === false && c.space) await deps.store.deleteSub(c.space, c.connId);
}

export const spacegroups: HubModule = { prefix: 'spacegroups', human };
