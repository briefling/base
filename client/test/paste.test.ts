import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertAt, isLongPaste, pasteName, previewOf, PASTE_CHARS, PASTE_LINES } from '../src/paste.ts';

test('isLongPaste: over 40 lines or over 4000 characters, not at the limits', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i}`).join('\n');
  assert.equal(isLongPaste(lines(PASTE_LINES)), false);
  assert.equal(isLongPaste(lines(PASTE_LINES + 1)), true);
  assert.equal(isLongPaste(lines(PASTE_LINES + 1).replace(/\n/g, '\r\n')), true);
  assert.equal(isLongPaste('x'.repeat(PASTE_CHARS)), false);
  assert.equal(isLongPaste('x'.repeat(PASTE_CHARS + 1)), true);
  assert.equal(isLongPaste(''), false);
});

test('pasteName: local date and time, zero-padded', () => {
  assert.equal(pasteName(new Date(2026, 0, 5, 9, 7)), 'collage-2026-01-05-0907.txt');
  assert.equal(pasteName(new Date(2026, 10, 21, 14, 32)), 'collage-2026-11-21-1432.txt');
});

test('previewOf: first 6 lines, more only beyond them, trailing newlines and CRLF ignored', () => {
  assert.deepEqual(previewOf('a\nb\nc'), { head: 'a\nb\nc', more: false });
  assert.deepEqual(previewOf('1\n2\n3\n4\n5\n6\n\n\n'), { head: '1\n2\n3\n4\n5\n6', more: false });
  assert.deepEqual(previewOf('1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7'), { head: '1\n2\n3\n4\n5\n6', more: true });
});

test('insertAt: replaces the selection, caret after the text', () => {
  assert.deepEqual(insertAt('hello world', 6, 11, 'there'), { value: 'hello there', caret: 11 });
  assert.deepEqual(insertAt('ab', 1, 1, 'X'), { value: 'aXb', caret: 2 });
});
