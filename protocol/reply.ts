// « Reply » to one message (Slack style), shared by the hub and the client. The reply carries `replyTo`, frozen when it
// is sent: the original's id, author and an excerpt of its text, shown above the reply; a click jumps to the original
// (still there when edited or deleted since: a deleted message keeps its item). The author quoted is told like an
// @mention (hub/src/reply.ts), an agent woken like one. Pure functions, tested in hub/test/reply.test.ts.
import type { Message, ReplyTo } from './frames.ts';

/** Length of the excerpt kept in `replyTo.text` (characters, before the « … »). */
export const REPLY_EXCERPT = 140;

/** One line of at most REPLY_EXCERPT characters: Markdown marks and runs of blanks folded, « … » when cut. */
export function replyExcerpt(text: string): string {
  const flat = text.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>~]+/g, '').replace(/\s+/g, ' ').trim();
  const chars = [...flat]; // never cut an emoji or a surrogate pair in two
  return chars.length > REPLY_EXCERPT ? chars.slice(0, REPLY_EXCERPT).join('').trimEnd() + '…' : flat;
}

/**
 * A message one may reply to: a real message of a person or an agent (not a system line, a notice, a deleted one, an
 * answer shown inside its card, nor a voice-channel request).
 */
export function canReplyTo(m: Pick<Message, 'author' | 'type' | 'deleted' | 'notice' | 'voiceAsk' | 'plugin'>): boolean {
  return m.author.kind !== 'system' && !m.deleted && !m.notice && !m.plugin && !m.voiceAsk && m.type !== 'answer';
}

/** The frozen `replyTo` of a reply to `orig`: `name` = its author's display name now, an attachment's name when it has no text. */
export function replyToOf(orig: Pick<Message, 'id' | 'author' | 'text' | 'files'>, name: string): ReplyTo {
  const text = replyExcerpt(orig.text) || (orig.files?.[0] ? `📎 ${orig.files[0].name}` : '');
  return { id: orig.id, author: { kind: orig.author.kind === 'agent' ? 'agent' : 'human', id: orig.author.id }, name: name.slice(0, 60), text };
}

/** The human a reply notifies like an @mention (none: replying to oneself, to an agent, or to a former member). */
export function replyHuman(r: ReplyTo | undefined, author: string, members: readonly string[]): string[] {
  return r && r.author.kind === 'human' && r.author.id !== author && members.includes(r.author.id) ? [r.author.id] : [];
}

/** The agent a reply addresses like an @mention, when it is one of `agents`. */
export const replyAgent = (r: ReplyTo | undefined, agents: readonly string[]): string | null =>
  r?.author.kind === 'agent' && agents.includes(r.author.id) ? r.author.id : null;
