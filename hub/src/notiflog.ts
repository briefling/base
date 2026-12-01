// History of the notifications (protocol/notiflog.ts), hub side. Written by the Push Lambda (hub/src/push.ts,
// hub/src/reminders.ts) through `logNotif`, with the exact recipients of the push it computes (protocol/notify.ts, the
// mutes applied by `withoutMuted` and `yourTurnTo` upstream), whether or not they have a device. Read by its person
// only, for themselves: `notif.list` → `notif.list` (the NOTIF_MAX most recent of the last NOTIF_TTL_MS, titles read
// now through the sealed store, each one re-checked: still a member, conversation still visible to them), `notif.seen`
// (the menu opened: the dot goes), `notif.read` (one clicked, or `ids`: « Mark all read »). A module without on/off, plugged in through
// hub/src/modules.ts.
import { createHash } from 'node:crypto';
import type { HubFrame, Principal } from '../../protocol/frames.ts';
import { NOTIF_ID_RE, NOTIF_MAX, NOTIF_TTL_MS, type NotifItem, type NotifRow } from '../../protocol/notiflog.ts';
import type { Reminder } from '../../protocol/reminders.ts';
import { canSee, need, type Deps, type Store } from './router.ts';
import { visibleTo } from './access.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;

/** Keeps one notification for each of `users` (`key`: what rang, hashed into the row id). Best effort: a failed write
 *  is logged and never stops the push. */
export async function logNotif(store: Pick<Store, 'putNotifs'>, users: readonly string[], at: number, key: string, row: Omit<NotifRow, 'id' | 'at'>): Promise<void> {
  const to = [...new Set(users)];
  if (!to.length) return;
  const id = `${String(at).padStart(13, '0')}-${createHash('sha256').update(key).digest('base64url').slice(0, 12)}`;
  try { await store.putNotifs(to, { id, at, ...row }) } catch (e) { console.error('notif_log_failed', (e as Error)?.name) }
}

const THREAD_KINDS: ReadonlySet<NotifRow['kind']> = new Set(['turn', 'approve', 'lost', 'msg']);
const REMINDER_ITEM = 'REMINDER'; // hub/src/reminders.ts ITEM

/** My rows, newest first, as the menu shows them: dropped when no longer mine to see (space left or archived,
 *  conversation gone or made private, signal or reminder deleted). Read = clicked, or its conversation read since. */
export async function notifItems(deps: Pick<Deps, 'store' | 'now'>, me: string): Promise<NotifItem[]> {
  const since = deps.now() - NOTIF_TTL_MS;
  const rows = (await deps.store.listNotifs(me, NOTIF_MAX)).filter(r => r.at > since);
  if (!rows.length) return [];
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const spaces = new Map(await Promise.all(uniq(rows.map(r => r.space)).map(async id => [id, await deps.store.getSpace(id)] as const)));
  const threads = new Map(await Promise.all(uniq(rows.map(r => r.thread)).map(async id => [id, await deps.store.getThread(id)] as const)));
  const marks = new Map<string, number>(); // thread -> my read mark
  for (const s of uniq(rows.filter(r => r.thread).map(r => r.space)))
    for (const m of await deps.store.seenMarks(me, s, uniq(rows.filter(r => r.space === s).map(r => r.thread)))) marks.set(m.thread, m.at);
  const items = await Promise.all(rows.map(async (r): Promise<NotifItem | null> => {
    const sp = spaces.get(r.space);
    if (!sp || (r.kind !== 'invite' && !canSee(sp, me))) return null;
    const th = r.thread ? threads.get(r.thread) : null;
    const thOk = !!th && th.space === r.space && visibleTo(th, me) && !th.memoryReview;
    const { upd, ref, read, thread, msg, ...base } = r;
    const out = (title: string, keepThread: boolean, isRead: boolean): NotifItem =>
      ({ ...base, ...(keepThread && thread ? { thread, ...(msg ? { msg } : {}) } : {}), title, read: isRead });
    if (THREAD_KINDS.has(r.kind)) return thOk ? out(th!.title, true, !!read || (marks.get(th!.id) ?? 0) >= (upd ?? Infinity)) : null;
    if (r.kind === 'radar') { const s = ref ? await deps.store.getSignal(r.space, ref) : null; return s ? out(s.title, false, !!read) : null; }
    if (r.kind === 'reminder') {
      const it = ref ? await deps.store.getItem<Reminder & { version: number }>(r.space, REMINDER_ITEM, ref) : null;
      return it && it.for === me ? out(it.title, thOk, !!read) : null;
    }
    if (r.kind === 'invite') return out(sp.name ?? sp.id, false, !!read);
    return out('', false, !!read); // memory: the client words it with `n`
  }));
  return items.filter((x): x is NotifItem => !!x);
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(f.type === 'notif.list' || f.type === 'notif.seen' || f.type === 'notif.read', 'unknown_type');
  need(who.kind === 'human', 'forbidden');
  if (f.type === 'notif.list') {
    need(typeof f.client_id === 'string' && f.client_id.length > 0 && f.client_id.length <= 64);
    const [items, seenAt] = await Promise.all([notifItems(deps, who.id), deps.store.notifSeen(who.id)]);
    await reply({ v: 2, type: 'notif.list', client_id: f.client_id, items, seenAt });
    return;
  }
  if (f.type === 'notif.seen') {
    need(Number.isSafeInteger(f.at) && f.at > 0 && f.at <= deps.now() + 60_000);
    await deps.store.putNotifSeen(who.id, f.at);
    return;
  }
  // One (a click) or several (« Mark all read », at most what the menu lists): mine only, the key is under my own USER#.
  const ids: unknown[] = f.ids !== undefined ? f.ids : [f.id];
  need(Array.isArray(ids) && ids.length > 0 && ids.length <= NOTIF_MAX && ids.every(id => typeof id === 'string' && NOTIF_ID_RE.test(id)));
  for (const id of new Set(ids as string[])) await deps.store.readNotif(who.id, id);
}

export const notiflog: HubModule = { prefix: 'notif', human };
