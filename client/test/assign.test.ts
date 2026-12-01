import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignable, assignedAgent, assignedTo, canAssign } from '../src/assign.ts';

const gl = { kind: 'thread' as const, issue: { repo: 'acme/app', number: 6, url: '' }, board: { node: 'gl:acme/app#6', column: 'status::todo', labels: ['dev::gaston', 'bug'], state: 'OPEN' as const, vetting: false, sig: '', forge: 'gitlab' as const } };

test('assign: dev:x and dev::x name the agent; only a trusted member, in a GitLab issue thread of a board-driven space', () => {
  assert.deepEqual([assignedAgent('dev::Kevin'), assignedAgent('dev:kevin'), assignedAgent('dev:::k'), assignedAgent('devx:k')], ['kevin', 'kevin', null, null]);
  assert.deepEqual(assignedTo(['bug', 'dev::gaston', 'dev:kevin']), ['gaston', 'kevin']);
  assert.equal(canAssign(gl, true, true), true);
  assert.equal(canAssign(gl, true, false), false);
  assert.equal(canAssign(gl, false, true), false);
  assert.equal(canAssign({ ...gl, board: { ...gl.board, forge: undefined as any } }, true, true), false); // GitHub: labels only
});

test('assign: the menu lists the space\'s agents but the one already alone assigned; two assigned = all of them', () => {
  const people = [{ id: 'blair', name: 'Blair', kind: 'human' as const }, { id: 'gaston', name: 'Gaston', kind: 'agent' as const },
    { id: 'kevin', name: 'Kevin', kind: 'agent' as const }, { id: 'old', name: 'Old', kind: 'agent' as const, gone: true }];
  assert.deepEqual(assignable(people, ['dev::gaston']), ['kevin']);
  assert.deepEqual(assignable(people, []), ['gaston', 'kevin']);
  assert.deepEqual(assignable(people, ['dev:gaston', 'dev:kevin']), ['gaston', 'kevin']);
});
