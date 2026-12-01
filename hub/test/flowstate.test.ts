// flow.state reports (hub/src/flowstate.ts): the optional `perm` of an ACP bridge (step 3 of the bridge flow plan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlowState } from '../src/flowstate.ts';

const base = { paused: null, current: null, usage: { task: { day: 0, month: 0 }, discussion: { day: 0, month: 0 } }, caps: { day: null, month: null }, alerts: [] };

test('parseFlowState: no perm = no key (exact frames stay as they were)', () => {
  assert.deepEqual(parseFlowState(base), base);
});
test('parseFlowState: perm kept cleaned and cut; a malformed one refuses the report', () => {
  const out = parseFlowState({ ...base, perm: { at: 9, ref: 'a/b#1', what: 'git\npush', fix: 'x'.repeat(400) } });
  assert.deepEqual(out?.perm, { at: 9, ref: 'a/b#1', what: 'git push', fix: 'x'.repeat(300) });
  assert.equal(parseFlowState({ ...base, perm: { at: 9, ref: 'a/b#1', what: '', fix: 'f' } }), null);
  assert.equal(parseFlowState({ ...base, perm: 'git push' }), null);
});
