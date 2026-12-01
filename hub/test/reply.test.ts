import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReplyTo, REPLY_EXCERPT, replyAgent, replyExcerpt, replyHuman, replyToOf } from '../../protocol/reply.ts';

test('replyExcerpt: one line, Markdown marks and code blocks dropped, cut at REPLY_EXCERPT with an ellipsis, emojis whole', () => {
  assert.equal(replyExcerpt('**Bold**  and `code`\n\n> quoted'), 'Bold and code quoted');
  assert.equal(replyExcerpt('see\n```ts\nconst x = 1;\n```\nok'), 'see ok');
  const long = '😀'.repeat(REPLY_EXCERPT + 5);
  assert.equal(replyExcerpt(long), '😀'.repeat(REPLY_EXCERPT) + '…');
  assert.equal(replyExcerpt('x'.repeat(REPLY_EXCERPT)), 'x'.repeat(REPLY_EXCERPT), 'exactly the limit: not cut');
});

test('replyToOf: frozen id, author, name (60 max); an attachment name when there is no text', () => {
  const m = { id: 'm1', author: { kind: 'human' as const, id: 'u1' }, text: '', files: [{ id: 'f', name: 'shot.png', mime: 'image/png', size: 1 }] };
  assert.deepEqual(replyToOf(m, 'N'.repeat(80)), { id: 'm1', author: { kind: 'human', id: 'u1' }, name: 'N'.repeat(60), text: '📎 shot.png' });
});

test('canReplyTo / replyHuman / replyAgent: who a reply may target and reaches', () => {
  const base = { author: { kind: 'human' as const, id: 'a' }, type: 'text' as const };
  assert.equal(canReplyTo(base), true);
  for (const x of [{ author: { kind: 'system' as const, id: 'ci' } }, { deleted: { at: 1, by: 'a' } }, { notice: true as const }, { voiceAsk: true as const }, { type: 'answer' as const }])
    assert.equal(canReplyTo({ ...base, ...x }), false, JSON.stringify(x));
  const r = { id: 'm', author: { kind: 'human' as const, id: 'b' }, name: 'B', text: 't' };
  assert.deepEqual(replyHuman(r, 'a', ['a', 'b']), ['b']);
  assert.deepEqual(replyHuman(r, 'b', ['a', 'b']), [], 'not oneself');
  assert.deepEqual(replyHuman(r, 'a', ['a']), [], 'not a former member');
  assert.deepEqual(replyHuman(undefined, 'a', ['a']), []);
  const ag = { ...r, author: { kind: 'agent' as const, id: 'gaston' } };
  assert.deepEqual([replyHuman(ag, 'a', ['a', 'gaston']), replyAgent(ag, ['gaston']), replyAgent(ag, ['other']), replyAgent(r, ['b'])], [[], 'gaston', null, null]);
});
