import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forceState } from '../src/forceview.ts';

const th = (x: any = {}) => ({ id: 't1', space: 's', title: 'T', owner: 'gaston', state: 'calm', updatedAt: 1, version: 1, ...x }) as any;
const facts = (q: boolean, p = false, b = false) => ({ queued: () => q, parked: () => p, board: () => b });

test('forceState: a queued thread can be forced; a dependency greys it with its reason; nothing to force otherwise', () => {
  assert.deepEqual(forceState(th(), facts(true)), { block: null });
  assert.equal(forceState(th(), facts(false)), null, 'not waiting for its agent: no button');
  assert.equal(forceState(th({ kind: 'topic' }), facts(true)), null);
  assert.equal(forceState(th({ state: 'done' }), facts(true)), null);
  assert.deepEqual(forceState(th({ after: [{ id: 'a', title: 'A', state: 'wait' }] }), facts(false)), { block: 'after' });
  assert.deepEqual(forceState(th({ after: [{ id: 'a', title: 'A', state: 'done' }] }), facts(true)), { block: null });
  assert.deepEqual(forceState(th(), facts(false, true)), { block: 'parked' });
  assert.deepEqual(forceState(th(), facts(true, false, true)), { block: 'board' });
});
