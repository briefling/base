import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fsCount, fsMode, fsNoAgent, fsRestartSpace, fsRows } from '../src/firststeps.ts';

const s = (done: Record<string, number> = {}, at = 100) => ({ at, done });

test('fsRows: the four lines in order, the first not done is next, each leads to its screen', () => {
  const r = fsRows(s({ invite: 1 }), { admin: true, agentOn: true });
  assert.deepEqual(r.map(x => x.step), ['agent', 'lounge', 'plan', 'invite', 'board'], 'the assistant first, the optional ones last');
  assert.deepEqual(r.map(x => x.done), [false, false, false, true, false]);
  assert.deepEqual(r.map(x => x.next), [true, false, false, false, false]);
  assert.deepEqual(r.map(x => x.target), ['agents', 'lounge', 'lounge', 'members', 'work']);
  assert.deepEqual(r.map(x => x.optional), [false, false, false, true, true], 'inviting the team and the board are optional');
  assert.ok(r.every(x => !x.blocked));
});

test('fsRows: a member who is not admin cannot open Settings (ask the admin); the first thread waits for an assistant', () => {
  const r = fsRows(s(), { admin: false, agentOn: false });
  assert.deepEqual(r.map(x => x.target), [null, 'lounge', 'lounge', null, null]);
  assert.deepEqual(r.map(x => x.blocked), [false, false, true, false, false]);
  assert.deepEqual(r.map(x => x.next), [true, false, false, false, false], 'no assistant: plugging one in is the line to do first');
  assert.equal(fsRows(s({ plan: 5 }), { admin: false, agentOn: false })[2].blocked, false, 'a first thread done is never blocked');
});

test('fsMode: open while a step is left, folded once all done, hidden once that checklist was hidden', () => {
  assert.equal(fsMode(null, null), 'hidden', 'no checklist in this space (existing spaces: opt-in)');
  assert.equal(fsMode(s({ invite: 1 }), null), 'open');
  const all = s({ invite: 1, agent: 2, lounge: 3, plan: 4 }, 100);
  assert.equal(fsMode(all, null), 'folded');
  assert.equal(fsMode(all, '100'), 'hidden');
  assert.equal(fsMode({ ...all, at: 200 }, '100'), 'folded', 'a relaunch (new at) shows it again');
  assert.equal(fsMode(s({}, 100), '100'), 'hidden', 'Hide works before the steps are done');
  assert.equal(fsMode(s({}, 200), '100'), 'open', 'a relaunch shows it again');
  assert.equal(fsMode(s({ agent: 1, lounge: 2, plan: 3 }), null), 'folded', 'done without inviting the team (optional)');
});

test('fsCount: the required steps only', () => {
  assert.deepEqual(fsCount(fsRows(s({ invite: 1, agent: 2 }), { admin: true, agentOn: true })), { n: 1, total: 3 });
});

test('fsNoAgent: the fallback line while no assistant is connected and the first thread is left', () => {
  assert.equal(fsNoAgent(s(), false), true);
  assert.equal(fsNoAgent(s(), true), false);
  assert.equal(fsNoAgent(s({ plan: 1 }), false), false);
});

test('fsRestartSpace: the space on screen, else Home, else the first', () => {
  assert.equal(fsRestartSpace('acme', ['home', 'acme']), 'acme');
  assert.equal(fsRestartSpace(null, ['acme', 'home']), 'home');
  assert.equal(fsRestartSpace('gone', ['acme']), 'acme');
  assert.equal(fsRestartSpace(null, []), null);
});
