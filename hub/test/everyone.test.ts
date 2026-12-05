// « @all » (protocol/everyone.ts): the pure rules, then the hub's post path (who it rings for, mute, access, names).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { everyoneTo, isAllName, mentionsAll, offersAll } from '../../protocol/everyone.ts';

test('everyone: @all is its own token, case and accents ignored', () => {
  assert.equal(mentionsAll('@all please read'), true);
  assert.equal(mentionsAll('Hi @ALL.'), true);
  assert.equal(mentionsAll('(@All)'), true);
  assert.equal(mentionsAll('@allison and @ball'), false, 'a longer name is not @all');
  assert.equal(mentionsAll('all of you, mail@all.com? no: mail@all'), true, 'the same token rule as the mentions');
  assert.equal(mentionsAll('to all'), false);
});

test('everyone: a lead\'s @all targets every member in General, the participants elsewhere; nobody for a non-lead', () => {
  const members = ['blair', 'joachim', 'aurore'];
  assert.deepEqual(everyoneTo('@all', true, true, members, undefined), members, 'General: every member');
  assert.deepEqual(everyoneTo('@all', true, false, members, ['blair', 'joachim', 'gone']), ['blair', 'joachim'], 'participants still members');
  assert.deepEqual(everyoneTo('@all', true, false, members, undefined), [], 'no participant known: nobody');
  assert.deepEqual(everyoneTo('@all', false, true, members, undefined), [], 'not a lead: plain text');
  assert.deepEqual(everyoneTo('hello all', true, true, members, undefined), []);
});

test('everyone: « All » is a reserved name; the autocompletion offers it to leads only', () => {
  for (const n of ['all', 'All', 'ALL', ' a-l.l ', 'Àll']) assert.equal(isAllName(n), true, n);
  for (const n of ['Allison', 'Al', 'ball']) assert.equal(isAllName(n), false, n);
  assert.equal(offersAll('', true), true);
  assert.equal(offersAll('Al', true), true);
  assert.equal(offersAll('alx', true), false);
  assert.equal(offersAll('a', false), false);
});
