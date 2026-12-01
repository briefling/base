// « Reply » to one message, client side (protocol/reply.ts): which message each composer is replying to. One per
// conversation, kept for this tab only (a reload forgets it, like a draft's banner); the hub builds the frozen
// `replyTo` from its own copy, so what is held here only feeds the banner. DOM-free, tested in client/test.
import type { Message, ReplyTo } from '../../protocol/frames.ts';
import { canReplyTo, replyToOf } from '../../protocol/reply.ts';

export type Replying = Map<string, ReplyTo>;

/** Reply to `m` from the composer of its conversation (the previous target of that composer is replaced). */
export function startReply(r: Replying, m: Message, name: string): boolean {
  if (!canReplyTo(m)) return false;
  r.set(m.thread, replyToOf(m, name));
  return true;
}

/** Fields of the `post` frame of conversation `thread`: `reply` when its composer replies to a message. */
export const replyPayload = (r: Replying, thread: string): { reply?: string } => {
  const x = r.get(thread);
  return x ? { reply: x.id } : {};
};

/** Where a click on a quote goes: the original's conversation (another one for a topic opened from General), its id. */
export const replyJump = (m: Pick<Message, 'thread' | 'replyTo'>): { thread: string; msg: string } | null =>
  m.replyTo ? { thread: m.replyTo.thread ?? m.thread, msg: m.replyTo.id } : null;
