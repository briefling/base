import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportToggle } from '../src/exportview.ts';

test('exportToggle: attachments bring the conversations, removing the conversations removes the attachments', () => {
  assert.deepEqual(exportToggle(['memory'], 'files', true), ['memory', 'threads', 'files']);
  assert.deepEqual(exportToggle(['memory', 'threads', 'files'], 'threads', false), ['memory']);
  assert.deepEqual(exportToggle(['memory', 'threads', 'files'], 'files', false), ['memory', 'threads']);
  assert.deepEqual(exportToggle(['skills'], 'memory', true), ['memory', 'skills'], 'always in EXPORT_PARTS order');
  assert.deepEqual(exportToggle(['memory'], 'memory', false), []);
});
