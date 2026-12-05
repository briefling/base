// Inbound mail (SES receiving): `<agent>+<space>@<mail domain>` from a member opens a Lounge topic of that space, the
// agent mentioned, the mail as data. Called by the MailIn Lambda (hub/src/handlers/mailin.ts) once SES stored the raw
// mail in S3. Every refusal is silent (no bounce, no answer: a reply would confirm the address to a spammer) and logged
// with its reason only, never an address nor the content. Rules in protocol/mailin.ts.
import PostalMime, { addressParser } from 'postal-mime';
import { visibleAgents } from '../../protocol/memory.ts';
import { AGENT_TOPICS_PER_DAY, EMAIL_RE, MAX_TEXT, topicText, type Message } from '../../protocol/frames.ts';
import { MAIL_BODY_MAX, MAIL_RAW_MAX, mailAuthenticated, mailPrompt, mailTarget, mailText, type SesVerdicts } from '../../protocol/mailin.ts';
import { broadcast, canSee, cap, deliver, mutateThread, publicThread, wakes, type Deps, type StoredThread } from './router.ts';
import { log } from './log.ts';

/** What the hub reads of the SES event (Lambda action): the message id (S3 key), the recipients and the verdicts. */
export interface MailReceipt { messageId: string; recipients: string[]; verdicts: SesVerdicts }

export type MailResult = 'opened' | 'too_big' | 'unparsed' | 'no_target' | 'unauthenticated' | 'no_space' | 'no_agent' | 'not_member' | 'limit';

export async function receiveMail(deps: Deps, domain: string, r: MailReceipt, raw: Uint8Array | null): Promise<MailResult> {
  const done = (result: MailResult, extra: object = {}) => { log('mail_in', { result, ...extra }); return result };
  if (!raw || raw.byteLength > MAIL_RAW_MAX) return done('too_big');
  // One mail, one target: the first recipient of our domain that names an agent and a space (Cc to two agents: one topic).
  const target = r.recipients.map(a => mailTarget(a, domain)).find(t => !!t);
  if (!target) return done('no_target');
  let mail: Awaited<ReturnType<typeof PostalMime.parse>>;
  try { mail = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer', maxNestingDepth: 20, maxRfc822NestingDepth: 0 }) }
  catch { return done('unparsed') }
  // The From must be one mailbox (a group or several addresses: no single author to check).
  const fromHeaders = mail.headers.filter(h => h.key === 'from');
  const authors = fromHeaders.length === 1 ? addressParser(fromHeaders[0].value) : [];
  const from = authors.length === 1 && !authors[0].group && authors[0].address ? authors[0].address.toLowerCase() : '';
  if (!EMAIL_RE.test(from)) return done('unauthenticated', { why: 'from' });
  const authRes = mail.headers.find(h => h.key === 'authentication-results')?.value;
  const how = mailAuthenticated(r.verdicts, from.split('@')[1], authRes);
  if (!how) return done('unauthenticated', { dmarc: r.verdicts.dmarcVerdict?.status, dkim: r.verdicts.dkimVerdict?.status, spam: r.verdicts.spamVerdict?.status, virus: r.verdicts.virusVerdict?.status });
  const space = await deps.store.getSpace(target.space);
  if (!space || space.archived) return done('no_space');
  if (!visibleAgents(space).includes(target.agent)) return done('no_agent', { space: space.id });
  // The sender: an account of this address that may wake the agent in this space's Lounge (a lead, or a contributor),
  // exactly as if they had posted there. A plain member who cannot wake an agent by posting cannot by mail either.
  const ids = deps.users ? await deps.users.findByEmail(from) : [];
  const who = ids.find(id => canSee(space, id) && wakes(space, id, { kind: 'topic' }));
  if (!who) return done('not_member', { space: space.id });
  const day = new Date(deps.now()).toISOString().slice(0, 10);
  if (!(await deps.store.countAgentTopic(space.id, target.agent, day, AGENT_TOPICS_PER_DAY))) return done('limit', { space: space.id, agent: target.agent });
  const body = (mail.text ?? '').replace(/\r\n/g, '\n');
  const cut = [...body].length > MAIL_BODY_MAX;
  const subject = (mail.subject ?? '').slice(0, 200);
  const text = mailText(cap(target.agent), subject, cut ? [...body].slice(0, MAIL_BODY_MAX).join('') : body, cut, mail.attachments.length).slice(0, MAX_TEXT);
  const topicId = deps.newId();
  // The topic is the sender's (author): its later replies notify them as any topic they opened. The first message is the
  // hub's (system), so the mail never reads as something they typed in the app.
  const topic: StoredThread = await mutateThread(deps, null, { type: 'noop' },
    { id: topicId, space: space.id, title: (subject.trim() || `Mail to ${cap(target.agent)}`).slice(0, 80), owner: target.agent, kind: 'topic', author: who, text: topicText(text) },
    undefined, t => ({ ...t, turns: { [target.agent]: { at: 0, active: false } } }));
  const first: Message = { id: deps.newId(), thread: topic.id, author: { kind: 'system', id: 'briefling' }, type: 'text', text: `✉️ ${space.names?.[who] ?? 'Member'}\n\n${text}`.slice(0, MAX_TEXT), at: deps.now() };
  await deps.store.upsertMessage(first);
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'thread.upserted', data: publicThread(topic) });
  await broadcast(deps, space.id, { v: 2, type: 'event', event: 'message.created', data: first });
  // The turn: the mail framed as data, as a message of the sender, never stored (the topic shows the mail itself).
  const ask: Message = { id: deps.newId(), thread: topic.id, author: { kind: 'human', id: who }, type: 'text', text: mailPrompt(space.names?.[who] ?? 'Member', text), at: deps.now() };
  await deliver(deps, space, topic, ask, []);
  return done('opened', { space: space.id, agent: target.agent, thread: topic.id, how });
}
