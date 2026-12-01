import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '../../protocol/frames.ts';
import { replyJump, replyPayload, startReply, type Replying } from '../src/reply.ts';

const msg = (x: Partial<Message> = {}): Message => ({ id: 'm1', thread: 't1', author: { kind: 'human', id: 'u1' }, type: 'text', text: 'Hello **there**', at: 1, ...x });

test('reply: one target per composer, replaced by the next, its id only in the post frame', () => {
  const r: Replying = new Map();
  assert.deepEqual(replyPayload(r, 't1'), {});
  assert.equal(startReply(r, msg(), 'Ulysse'), true);
  assert.deepEqual(r.get('t1'), { id: 'm1', author: { kind: 'human', id: 'u1' }, name: 'Ulysse', text: 'Hello there' });
  startReply(r, msg({ id: 'm2' }), 'Ulysse');
  assert.deepEqual([replyPayload(r, 't1'), replyPayload(r, 't2')], [{ reply: 'm2' }, {}]);
  for (const x of [{ deleted: { at: 1, by: 'u1' } }, { author: { kind: 'system' as const, id: 'ci' } }, { notice: true as const }])
    assert.equal(startReply(new Map(), msg(x), 'X'), false, JSON.stringify(x));
});

test('replyJump: the original in this conversation, or in General for a topic opened from a General reply', () => {
  const rt = { id: 'o1', author: { kind: 'agent' as const, id: 'gaston' }, name: 'Gaston', text: 'x' };
  assert.deepEqual(replyJump(msg({ replyTo: rt })), { thread: 't1', msg: 'o1' });
  assert.deepEqual(replyJump(msg({ replyTo: { ...rt, thread: 'general-s' } })), { thread: 'general-s', msg: 'o1' });
  assert.equal(replyJump(msg()), null);
});
