import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FileRef, Message } from '../../protocol/frames.ts';
import { imageRuns } from '../src/imagestrip.ts';
import { convImages } from '../src/viewer.ts';

const img = (id: string): FileRef => ({ id, name: `${id}.png`, mime: 'image/png', size: 1 });
const pdf = (id: string): FileRef => ({ id, name: `${id}.pdf`, mime: 'application/pdf', size: 1 });
const msg = (id: string, text: string, files?: FileRef[], extra: Partial<Message> = {}): Message =>
  ({ id, thread: 't', author: { kind: 'agent', id: 'marcel' }, type: 'text', text, at: 1, ...(files ? { files } : {}), ...extra });
const all = () => true;
const runs = (ms: (Message | null)[], follows: (i: number) => boolean = all) => {
  const r = imageRuns(ms, follows);
  return { heads: Object.fromEntries([...r.heads].map(([k, v]) => [k, v.map(f => f.id)])), hidden: [...r.hidden] };
};

test('the plugin case: a text then one message per image, folded into the first image message', () => {
  const ms = [msg('t', 'Voilà les captures'), msg('a', '', [img('i1')]), msg('b', '', [img('i2')]), msg('c', ' ', [img('i3')])];
  assert.deepEqual(runs(ms), { heads: { a: ['i1', 'i2', 'i3'] }, hidden: ['b', 'c'] });
});

test('the band keeps the viewer order (convImages walks the same images in the same order)', () => {
  const ms = [msg('a', '', [img('i1'), img('i2')]), msg('b', '', [img('i3')])];
  assert.deepEqual(imageRuns(ms, all).heads.get('a')!.map(f => f.id), convImages(ms).map(f => f.id));
});

test('a single image message, or one message with several images, folds nothing', () => {
  assert.deepEqual(runs([msg('a', '', [img('i1')])]), { heads: {}, hidden: [] });
  assert.deepEqual(runs([msg('a', 'two', [img('i1'), img('i2')]), msg('b', 'text after')]), { heads: {}, hidden: [] });
});

test('a head may carry text; a follower with text, a quote, a non-image file or deleted breaks the run', () => {
  assert.deepEqual(runs([msg('a', 'look', [img('i1')]), msg('b', '', [img('i2')])]).heads, { a: ['i1', 'i2'] });
  for (const b of [msg('b', 'caption', [img('i2')]), msg('b', '', [img('i2')], { replyTo: { id: 'x' } as Message['replyTo'] }),
    msg('b', '', [img('i2'), pdf('d')]), msg('b', '', [img('i2')], { deleted: { at: 2, by: 'marcel' } })])
    assert.deepEqual(runs([msg('a', '', [img('i1')]), b]).hidden, [], b.id);
});

test('not grouped under the one before (other author, too late, reactions): a new run starts', () => {
  const ms = [msg('a', '', [img('i1')]), msg('b', '', [img('i2')]), msg('c', '', [img('i3')]), msg('d', '', [img('i4')])];
  assert.deepEqual(runs(ms, i => i !== 2), { heads: { a: ['i1', 'i2'], c: ['i3', 'i4'] }, hidden: ['b', 'd'] });
});

test('a notice in between is skipped, a non-message item (topic card) breaks the run', () => {
  const notice = msg('n', 'status', undefined, { notice: true });
  assert.deepEqual(runs([msg('a', '', [img('i1')]), notice, msg('b', '', [img('i2')])]).heads, { a: ['i1', 'i2'] });
  assert.deepEqual(runs([msg('a', '', [img('i1')]), null, msg('b', '', [img('i2')])]), { heads: {}, hidden: [] });
});
