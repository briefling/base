import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barViewKey, barViewOf, parseBarView } from '../src/barview.ts';

test('bar view: Feed by default, Topics once chosen, always Topics without a Feed', () => {
  assert.equal(parseBarView(null), 'feed');
  assert.equal(parseBarView('nope'), 'feed');
  assert.equal(parseBarView('topics'), 'topics');
  assert.equal(barViewOf(true, null), 'feed');
  assert.equal(barViewOf(true, 'topics'), 'topics');
  assert.equal(barViewOf(false, 'feed'), 'topics', 'general module off: no Feed to show');
  assert.notEqual(barViewKey('a'), barViewKey('b'), 'one choice per space');
});
