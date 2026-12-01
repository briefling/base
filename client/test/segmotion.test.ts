import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pillFrames, segKey } from '../src/segmotion.ts';

test('pill: slides from the old option to the new one, offset and width', () => {
  assert.deepEqual(pillFrames({ i: 0, x: 2, w: 80 }, { i: 2, x: 150, w: 60 }), [
    { transform: 'translateX(-148px)', width: '80px' }, { transform: 'none', width: '60px' }]);
  assert.deepEqual(pillFrames({ i: 2, x: 150.4, w: 60.2 }, { i: 1, x: 82, w: 68 })?.[0], { transform: 'translateX(68px)', width: '60px' });
});

test('pill: nothing on first display, on the same option, or when nothing moved', () => {
  assert.equal(pillFrames(undefined, { i: 1, x: 40, w: 40 }), null);
  assert.equal(pillFrames({ i: 1, x: 40, w: 40 }, { i: 1, x: 52, w: 46 }), null); // same option, a label grew: no slide
  assert.equal(pillFrames({ i: 0, x: 40, w: 40 }, { i: 1, x: 40.2, w: 40 }), null);
});

test('control identity: data-k first, else class and label', () => {
  assert.equal(segKey('bar-seg', 'seg bar-seg', 'View'), 'bar-seg');
  assert.equal(segKey(null, 'seg ln-period', 'Period'), 'seg ln-period|Period');
  assert.notEqual(segKey(null, 'seg pal-period', 'Period'), segKey(null, 'seg ln-period', 'Period'));
  assert.equal(segKey(null, 'seg in-seg', null), 'seg in-seg|');
});
