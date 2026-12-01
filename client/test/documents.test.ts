import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docFileName, docKey, docMime, shownVersion } from '../src/documents.ts';

test('download name: slug of the title, version, extension', () => {
  assert.equal(docFileName('Plan de migration — v2 (été)', 'md', 3), 'plan-de-migration-v2-ete-v3.md');
  assert.equal(docFileName('Rapport', 'html', 1), 'rapport-v1.html');
});

test('download name: never a path, a hidden file nor empty', () => {
  assert.equal(docFileName('../../etc/passwd', 'md', 1), 'etc-passwd-v1.md');
  assert.equal(docFileName('.env', 'md', 2), 'env-v2.md');
  assert.equal(docFileName('???', 'html', 1), 'document-v1.html');
  assert.equal(docFileName('文書', 'md', 1), 'document-v1.md');
  assert.ok(docFileName('a'.repeat(200), 'md', 9).length <= 60 + '-v9.md'.length);
  assert.equal(docFileName(`${'a'.repeat(59)}-b`, 'md', 1), `${'a'.repeat(59)}-v1.md`);
});

test('mime: the browser saves both formats as text', () => {
  assert.equal(docMime('md'), 'text/markdown;charset=utf-8');
  assert.equal(docMime('html'), 'text/html;charset=utf-8');
});

test('shown version: the picked one while it exists, else the latest', () => {
  assert.equal(shownVersion(null, 4), 4);
  assert.equal(shownVersion(2, 4), 2);
  assert.equal(shownVersion(7, 4), 4);
  assert.equal(shownVersion(0, 4), 4);
  assert.equal(docKey('d1', 3), 'd1:3');
});
