import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadDraft, leadsBadge, leadTags, recallGroups, recallUnder, undecided, viewGroups } from '../src/leadsview.ts';

const m = (id: string, at: number, kind: 'human' | 'agent', deleted = false) => ({ id, at, author: { kind, id: kind === 'agent' ? 'gaston' : 'blair' }, ...(deleted ? { deleted: { at, by: 'gaston' } } : {}) });

test('recallUnder: the first agent reply after the recall, nothing before it or without one', () => {
  const th = { leadsRecalled: [{ id: 'l', from: 'o', fromTitle: 'O', what: 'x', at: 10 }] };
  assert.equal(recallUnder(th, [m('a', 5, 'agent'), m('h', 9, 'human'), m('r', 12, 'agent'), m('r2', 14, 'agent')]), 'r');
  assert.equal(recallUnder(th, [m('h', 9, 'human')]), null, 'no reply yet');
  assert.equal(recallUnder(th, [m('d', 11, 'agent', true), m('r', 12, 'agent')]), 'r', 'a deleted reply is skipped');
  assert.equal(recallUnder({}, [m('r', 12, 'agent')]), null, 'nothing recalled');
});

test('recallGroups: one block per closed thread, in recall order; undecided: no decision and no thread opened', () => {
  const r = (id: string, from: string) => ({ id, from });
  assert.deepEqual(recallGroups([r('a', 'o1'), r('b', 'o2'), r('c', 'o1')]).map(g => [g.from, g.rs.map(x => x.id)]), [['o1', ['a', 'c']], ['o2', ['b']]]);
  assert.deepEqual(recallGroups([]), []);
  assert.equal(undecided({}), true);
  assert.equal(undecided({ decided: { how: 'here', by: 'b', at: 1 } }), false);
  assert.equal(undecided({ thread: 't' }), false, 'opened before Nov 18: decided');
});

test('leadTags: each tag once per lead, most used first then by name; untagged leads count for nothing', () => {
  assert.deepEqual(leadTags([{ tags: ['sbx', 'plugin'] }, { tags: ['plugin', 'plugin'] }, {}, { tags: [] }, { tags: ['cost'] }]),
    [{ tag: 'plugin', n: 2 }, { tag: 'cost', n: 1 }, { tag: 'sbx', n: 1 }]);
});

test('leadsBadge: the number of pending leads of the space, no badge at 0 or before the list came', () => {
  assert.equal(leadsBadge(new Map([['l1', {}], ['l2', {}]])), 2);
  assert.equal(leadsBadge(new Map()), undefined, 'every lead settled, opened or deleted');
  assert.equal(leadsBadge(undefined), undefined, 'list not loaded yet');
});

test('leadDraft: one line, 300 characters at most, tags with or without #, 2 at most, duplicates once', () => {
  assert.deepEqual(leadDraft('  fix   notifications\n desktop ', '#notify, notify'), { text: 'fix notifications desktop', tags: ['notify'] });
  assert.deepEqual(leadDraft('codemod', ''), { text: 'codemod', tags: [] });
  assert.deepEqual(leadDraft('   ', 'hub'), { error: 'empty' });
  assert.deepEqual(leadDraft('x'.repeat(301), ''), { error: 'long' });
  assert.deepEqual(leadDraft('x'.repeat(300), '#hub #infra'), { text: 'x'.repeat(300), tags: ['hub', 'infra'] });
  assert.deepEqual(leadDraft('x', 'a b c'), { error: 'tags' });
  assert.deepEqual(leadDraft('x', '#'), { text: 'x', tags: [] });
});

test('viewGroups: the leads noted by hand in one card, first, then one per closed thread in order', () => {
  const l = (id: string, from: string) => ({ id, from }) as any;
  assert.deepEqual(viewGroups([l('a', 'o1'), l('m1', 'manual'), l('b', 'o2'), l('m2', 'manual')]).map(g => [g.from, g.rs.map((x: any) => x.id)]),
    [['manual', ['m1', 'm2']], ['o1', ['a']], ['o2', ['b']]]);
});
