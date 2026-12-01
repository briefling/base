// Hub side of « Reply » (protocol/reply.ts): the `replyTo` a `post` with `reply` gets, built here from the stored
// original (never from what the client says it quoted), and who it reaches like an @mention. The notification and
// the agent wake-up go through the usual paths (messageTo + withoutMuted, `addressed`): this file only says who.
import type { Message, ReplyTo } from '../../protocol/frames.ts';
import { canReplyTo, replyHuman, replyToOf } from '../../protocol/reply.ts';
import { need, type Deps, type Space, type StoredThread } from './router.ts';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

/**
 * `replyTo` of a new message of `thread` answering its message `reply` (undefined: not a reply). Refused when the
 * frame names no message of that same conversation, or one that cannot be replied to (system line, deleted…).
 */
export async function replyToFor(deps: Pick<Deps, 'store'>, space: Space, thread: StoredThread | null, reply: unknown): Promise<ReplyTo | undefined> {
  if (reply === undefined) return undefined;
  need(typeof reply === 'string' && ID_RE.test(reply) && !!thread, 'bad_frame');
  const orig = await deps.store.getMessage(thread!.id, reply as string);
  need(!!orig && canReplyTo(orig), 'bad_frame');
  const name = orig!.author.kind === 'agent' ? cap(orig!.author.id) : space.names?.[orig!.author.id] ?? orig!.author.id.slice(0, 6);
  return replyToOf(orig!, name);
}

/** The human `msg` replies to, told like an @mention (mute included); none for an agent or oneself. */
export const repliedHumans = (space: Pick<Space, 'members'>, msg: Pick<Message, 'replyTo' | 'author'>): string[] =>
  replyHuman(msg.replyTo, msg.author.id, space.members);
