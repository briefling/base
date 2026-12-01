import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pollPicks, pollSummary, pollTally, pollVoters, voteKey, voterOf } from '../../protocol/poll.ts';
import { myPollPicks, pollRows, pollVotePicks, samePicks, voterCount } from '../src/poll.ts';

const ITEMS = [{ label: 'Db', q: 'Which one?', options: ['Dynamo', 'SQLite'] }, { label: 'Who', q: 'Who?', options: ['Author', 'Leads', 'Anyone'] }];
const VOTES = { 'h:blair': { picks: [1, 1], at: 30 }, 'a:gustave': { picks: [0, 1], at: 10, agent: true as const }, 'h:joachim': { picks: [1, 2], at: 20 } };

test('voter keys: humans and agents apart, read back', () => {
  assert.equal(voteKey('human', 'gustave'), 'h:gustave');
  assert.equal(voteKey('agent', 'gustave'), 'a:gustave');
  assert.deepEqual(voterOf('a:gustave'), { kind: 'agent', id: 'gustave' });
  assert.deepEqual(voterOf('h:u-1:x'), { kind: 'human', id: 'u-1:x' });
});

test('pollPicks: one per point, an index or the option text (trimmed, any case), else null', () => {
  assert.deepEqual(pollPicks(ITEMS, [1, 'leads']), [1, 1]);
  assert.deepEqual(pollPicks(ITEMS, [' SQLite ', 2]), [1, 2]);
  for (const bad of [[1], [1, 1, 1], [2, 0], [1, 'nobody'], [1, ''], [0.5, 0], 'x', null, [true, 0]]) assert.equal(pollPicks(ITEMS, bad), null, JSON.stringify(bad));
});

test('pollVoters: names of the allowed agents, @ and case folded, unique, at most 5', () => {
  const allowed = ['gustave', 'marcel', 'a', 'b', 'c', 'd'];
  assert.deepEqual(pollVoters(undefined, allowed), []);
  assert.deepEqual(pollVoters(['@Gustave', 'marcel', 'gustave'], allowed), ['gustave', 'marcel']);
  assert.equal(pollVoters(['gaston'], allowed), null, 'not allowed (the author, or not an agent of the space)');
  assert.equal(pollVoters(['gustave', 'marcel', 'a', 'b', 'c', 'd'], allowed), null, 'six names');
  assert.equal(pollVoters('gustave', allowed), null);
  assert.equal(pollVoters([''], allowed), null);
});

test('pollTally and pollSummary: per option, oldest vote first; agents marked; none said', () => {
  assert.deepEqual(pollTally(ITEMS, VOTES), [[['a:gustave'], ['h:joachim', 'h:blair']], [[], ['a:gustave', 'h:blair'], ['h:joachim']]]);
  const name = (k: string) => ({ 'h:blair': 'Blair', 'h:joachim': 'Joachim', 'a:gustave': 'Gustave' } as Record<string, string>)[k];
  assert.equal(pollSummary(ITEMS, VOTES, name), [
    'Votes (an agent\'s vote is an opinion, not a go):',
    '- Db: Dynamo 1 (Gustave, agent) · SQLite 2 (Joachim; Blair)',
    '- Who: Leads 2 (Gustave, agent; Blair) · Anyone 1 (Joachim)'].join('\n'));
  assert.equal(pollSummary(ITEMS, {}, name), 'Votes: none.');
  assert.ok(!pollSummary(ITEMS, VOTES, name).split('\n').some(l => l.startsWith('Db → ')), 'never read back as the answer');
});

test('pollRows: names, agent badge, my own vote marked', () => {
  const rows = pollRows(ITEMS, VOTES, 'blair', (kind, id) => kind === 'agent' ? id.toUpperCase() : id);
  assert.deepEqual(rows[0][1].map(w => [w.name, w.agent, w.me]), [['joachim', false, false], ['blair', false, true]]);
  assert.deepEqual(rows[0][0].map(w => [w.name, w.agent]), [['GUSTAVE', true]]);
  assert.deepEqual(rows[1][0], []);
  assert.deepEqual(pollRows(ITEMS, undefined, 'blair', (_, id) => id), [[[], []], [[], [], []]]);
});

test('my picks, the vote to send, nothing to send when unchanged', () => {
  assert.deepEqual(myPollPicks(VOTES, 'blair'), [{ choice: 1 }, { choice: 1 }]);
  assert.equal(myPollPicks(VOTES, 'zoe'), null);
  assert.deepEqual(pollVotePicks(ITEMS, [{ choice: 1 }]), [1, 0], 'a point left alone: its recommended choice');
  assert.equal(pollVotePicks(ITEMS, [{ choice: 1 }, { other: 'x' }]), null);
  assert.equal(samePicks([1, 1], VOTES['h:blair']), true);
  assert.equal(samePicks([1, 2], VOTES['h:blair']), false);
  assert.equal(samePicks([1, 1], undefined), false);
  assert.equal(voterCount(VOTES), 3); assert.equal(voterCount(undefined), 0);
});
