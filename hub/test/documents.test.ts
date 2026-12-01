import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOC_MAX_BYTES, DOC_MAX_WIRE, docFits, docFormat, docSize, docTitle } from '../../protocol/documents.ts';

test('documents: format, title and size checks', () => {
  assert.deepEqual(['md', 'html', 'pdf', 'MD', undefined].map(docFormat), ['md', 'html', null, null, null]);
  assert.equal(docTitle(' Plan\t de\u200b test\n'), 'Plan de test', 'one line, invisible characters dropped');
  assert.equal(docTitle(''), null); assert.equal(docTitle(7), null); assert.equal(docTitle('x'.repeat(121)), null);
  assert.equal(docSize('é'), 2, 'UTF-8 bytes');
  assert.equal(docSize('  '), null); assert.equal(docSize(null), null);
  assert.ok(docSize('a'.repeat(DOC_MAX_BYTES + 5))! > DOC_MAX_BYTES, 'too long without being encoded');
  assert.equal(docFits('a'.repeat(DOC_MAX_BYTES), DOC_MAX_BYTES), true);
  assert.equal(docFits('a', DOC_MAX_BYTES + 1), false);
  const quotes = '"'.repeat(DOC_MAX_WIRE / 2 + 1);
  assert.equal(docFits(quotes, docSize(quotes)!), false, 'each quote doubles once escaped');
});
