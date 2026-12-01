// History of the notifications (the bell of the sidebar header, client/src/notifmenu.ts; hub/src/notiflog.ts): every
// notification the Push Lambda computes for a person (hub/src/push.ts, recipients of protocol/notify.ts, mutes already
// applied) is also kept one row per recipient for NOTIF_TTL_MS, whether or not that person has a device subscribed.
// A row holds references only (conversation, message, signal, reminder, author ids): its title is read again at list
// time, through the sealed store and the access checks of that moment (a conversation left or made private disappears).
// Pure types and rules: DOM-free, imported by the hub, the client and the tests.

/** Why it rang: Your turn, an approval waiting, a turn lost, a new message, a strong Radar signal, memory entries to
 *  review, a reminder due, an invitation to a space. */
export const NOTIF_KINDS = ['turn', 'approve', 'lost', 'msg', 'radar', 'memory', 'reminder', 'invite'] as const;
export type NotifKind = typeof NOTIF_KINDS[number];
/** Kept 7 days (DynamoDB TTL, and filtered at read: the TTL deletes up to two days late). */
export const NOTIF_TTL_MS = 7 * 86_400_000;
/** The menu lists the 30 most recent. */
export const NOTIF_MAX = 30;
/** Row id: 13-digit ms then a hash, so the sort key orders them by time. */
export const NOTIF_ID_RE = /^\d{13}-[A-Za-z0-9_-]{6,22}$/;

/** Stored row (USER#<sub> / NOTIF#<id>). `upd`: the conversation's `updatedAt` when it rang (read once the person's read
 *  mark of it reaches that); `ref`: the Radar signal or the reminder; `n`: memory entries waiting; `read`: clicked. */
export interface NotifRow {
  id: string; at: number; kind: NotifKind; space: string;
  thread?: string; msg?: string; by?: string; byAgent?: true; upd?: number; ref?: string; n?: number; read?: true;
}
/** What `notif.list` sends: the row, its title read now ('' when the client words it: memory, invite), and whether it
 *  was read (clicked, or its conversation read since). */
export interface NotifItem extends Omit<NotifRow, 'upd' | 'read' | 'ref'> { title: string; read: boolean }

/** Count of the bell's dot: not read and newer than the last time the menu was opened (`seenAt`). */
export const notifUnseen = (items: readonly Pick<NotifItem, 'at' | 'read'>[], seenAt: number) => items.filter(i => !i.read && i.at > seenAt).length;

/** Where a click goes, in the shape a tapped notification has (client/src/main.ts routeNotif). */
export function notifTarget(i: Pick<NotifItem, 'kind' | 'space' | 'thread' | 'msg'>): { type: 'open'; space: string; thread?: string; msg?: string; view?: string } {
  if (i.kind === 'radar') return { type: 'open', space: i.space, view: 'radar' };
  if (i.kind === 'memory') return { type: 'open', space: i.space, view: 'memory' };
  if (i.kind === 'invite') return { type: 'open', space: i.space, view: 'join' };
  if (i.kind === 'reminder' && !i.thread) return { type: 'open', space: i.space, view: 'reminders' };
  return { type: 'open', space: i.space, thread: i.thread, ...(i.msg ? { msg: i.msg } : {}) };
}
