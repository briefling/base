import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, matches } from '../src/pftable.ts';

test('platform search: accents and case folded, every word in any field, empty query = all', () => {
  assert.equal(fold('Études ÀÉ'), 'etudes ae');
  assert.ok(matches('', ['x']));
  assert.ok(matches('   ', []));
  assert.ok(matches('etudes', ['Roux Études']));
  assert.ok(matches('ROUX etu', ['Roux Études', 'roux-etudes']));
  assert.ok(matches('paul atelier', ['Atelier Martin', 'atelier', 'Paul Roux']), 'words across fields');
  assert.ok(!matches('paul blair', ['Atelier Martin', 'Paul Roux']), 'every word must match');
  assert.ok(matches('sub-ana', ['Ana Martin', undefined, 'sub-ana']), 'an absent field is skipped');
});
