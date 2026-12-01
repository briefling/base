// « Private » switch of a Lounge topic (Thread.access): the frame `private.set`, its author only. The guard itself
// (who sees what) is the common gate of hub/src/access.ts, used by the router and every module; this file only turns
// it on and off. A module without on/off, plugged in through hub/src/modules.ts.
import { FAMILY_DEPTH, type Principal } from '../../protocol/frames.ts';
import { agentsOf, broadcast, id, memberSpace, mentions, mutateThread, need, publicThread, sendOne, type Deps, type StoredThread } from './router.ts';
import { forgetLeadsOf } from './leads.ts';
import type { HubModule } from './modules.ts';

/** Messages read back to find who was mentioned when a topic turns private. */
const PRIVATE_SCAN = 500;
/** Conversations of a topic's family switched with it, at most (the lists' family bound). */
const FAMILY_MAX = 100;

/**
 * « Private » switch of a Lounge topic (its human author only): on = access rebuilt from its author and the humans and
 * agents mentioned in it (not `people`: who wrote while it was public is not let in for that); off = no access list.
 * The threads opened from it follow, with the same list. The tabs left out get `thread.hidden` and drop it.
 */
async function setPrivate(deps: Deps, who: Principal, f: any) {
  need(id(f.thread) && typeof f.on === 'boolean');
  const cur = await deps.store.getThread(f.thread);
  need(!!cur && cur.kind === 'topic' && !cur.general && !cur.memoryReview && !cur.authorAgent && cur.author === who.id, 'forbidden');
  const space = await memberSpace(deps, who, cur!.space);
  if (!!cur!.access === f.on) return; // already so
  let access: string[] | undefined;
  if (f.on) {
    const agents = agentsOf(space), said = (await deps.store.lastMessages(cur!.id, PRIVATE_SCAN)).filter(m => m.author.kind === 'human').map(m => m.text);
    access = [...new Set([who.id, ...(cur!.mentioned ?? []), ...agents.filter(a => said.some(t => mentions(t, a)))])];
  }
  const set = (x: StoredThread): StoredThread => { const { access: _, ...rest } = x; return access ? { ...rest, access } : rest };
  // The topic and its family (threads opened from it, and theirs), within the same bounds as the lists' family.
  const family: string[] = [cur!.id], seen = new Set(family);
  for (let level = [cur!.id], d = 0; d < FAMILY_DEPTH && level.length; d++) {
    const next: string[] = [];
    for (const t of level) for (const c of (await deps.store.getThread(t))?.spawned ?? []) if (!seen.has(c) && seen.size < FAMILY_MAX) { seen.add(c); next.push(c); family.push(c); }
    level = next;
  }
  for (const tid of family) {
    const t = await deps.store.getThread(tid);
    if (!t || t.space !== space.id) continue;
    const thread = await mutateThread(deps, tid, { type: 'noop' }, undefined, undefined, set, false);
    await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(thread) });
    if (access) for (const sub of await deps.store.listSubs(space.id)) {
      if (sub.kind !== 'human' || access.includes(sub.principal)) continue;
      if ((await sendOne(deps, sub.connId, { v: 2, type: 'event', event: 'thread.hidden', data: { space: space.id, thread: tid } })) === false) await deps.store.deleteSub(space.id, sub.connId);
    }
  }
  if (access) await forgetLeadsOf(deps, space, family);
  console.log('thread_private', JSON.stringify({ space: space.id, thread: cur!.id, on: f.on, n: family.length, people: access?.length ?? 0 }));
}

export const privacy: HubModule = { prefix: 'private', async human(deps, who, f) { if (f.type === 'private.set') return await setPrivate(deps, who, f); need(false, 'unknown_type'); } };
