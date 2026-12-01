// Rules of the project memory: titles, pins, what every turn carries (protocol/memory.ts) and the Memory view's
// sections (client/src/memory.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryForTurn, pinCheck, pinnedChars, proposalIn, rulesForTurn, tagItemsIn, tagPrompt, titleIn, titleOf, untagged, MEMORY_PINS_CHARS, MEMORY_RULES_LISTED, MEMORY_TITLE_MAX, type MemoryEntry } from '../../protocol/memory.ts';
import { defaultSection, ofSection, pinAction, pinUsage, sectionCounts, shown, untaggedCount } from '../src/memory.ts';

const entry = (id: string, text: string, at: number, extra: Partial<MemoryEntry> = {}): MemoryEntry =>
  ({ id, space: 's', text, kind: 'fact', sources: ['src'], author: 'milan', thread: 't', by: 'blair', at, status: 'published', gate: 'ok', version: 1, ...extra });
const rule = (id: string, text: string, at: number, extra: Partial<MemoryEntry> = {}) => entry(id, text, at, { kind: 'rule', ...extra });

test('titles: one line, 1 to MEMORY_TITLE_MAX chars; an untitled rule shows the start of its text', () => {
  assert.equal(titleIn('  Token\n economy  '), 'Token economy');
  assert.deepEqual([titleIn(''), titleIn('  '), titleIn('x'.repeat(MEMORY_TITLE_MAX + 1)), titleIn(3), titleIn('a\u0007b')], [null, null, null, null, null]);
  assert.equal(titleIn('x'.repeat(MEMORY_TITLE_MAX)), 'x'.repeat(MEMORY_TITLE_MAX));
  assert.equal(proposalIn({ text: 'x', kind: 'rule', sources: ['s'], title: 'T' })?.title, 'T');
  assert.equal(proposalIn({ text: 'x', kind: 'rule', sources: ['s'], title: '' }), null);
  assert.equal('title' in proposalIn({ text: 'x', kind: 'rule', sources: ['s'] })!, false); // the hub refuses it: title_required
  assert.equal(titleOf(rule('a', 'Short rule.', 1)), 'Short rule.');
  const long = titleOf(rule('a', 'word '.repeat(40), 1));
  assert.ok(long.length <= MEMORY_TITLE_MAX && long.endsWith('…'), long);
  assert.equal(titleOf(rule('a', 'text', 1, { title: 'Mine' })), 'Mine');
});

test('pinCheck: a published rule, not pinned yet, within what the other pins leave; unpin only a pinned one', () => {
  const big = rule('big', 'b'.repeat(3000), 1, { pinned: { by: 'blair', at: 1 } });
  const small = rule('small', 's'.repeat(1000), 2), over = rule('over', 'o'.repeat(1001), 3);
  const all = [big, small, over, entry('f', 'fact', 4), rule('p', 'pending', 5, { status: 'pending' }), rule('arch', 'a'.repeat(3000), 6, { status: 'archived', pinned: { by: 'b', at: 1 } })];
  assert.equal(pinnedChars(all), 3000); // an archived rule no longer counts
  assert.deepEqual([pinCheck(all, small, true), pinCheck(all, over, true)], ['ok', 'pins_full']);
  assert.deepEqual([pinCheck(all, all[3], true), pinCheck(all, all[4], true), pinCheck(all, big, true)], ['bad_action', 'bad_action', 'bad_action']);
  assert.deepEqual([pinCheck(all, big, false), pinCheck(all, small, false)], ['ok', 'bad_action']);
});

test('rulesForTurn: pinned rules whole (oldest pin first, never cut: one past the budget goes to the index), the others by title', () => {
  const a = rule('a', 'A'.repeat(2500), 1, { title: 'A', pinned: { by: 'b', at: 10 } });
  const b = rule('b', 'B'.repeat(2000), 2, { title: 'B', pinned: { by: 'b', at: 20 } }); // two leads at once: over the cap
  const c = rule('c', 'Always C.', 3, { title: 'C' }), d = rule('d', 'Never D, untitled.', 4);
  const r = rulesForTurn([a, b, c, d, entry('f', 'A fact.', 5), rule('x', 'Archived.', 6, { status: 'archived' })]);
  assert.deepEqual(r.pinned, [{ id: 'a', title: 'A', text: 'A'.repeat(2500) }]);
  assert.ok(r.pinned.reduce((n, x) => n + x.text.length, 0) <= MEMORY_PINS_CHARS);
  assert.deepEqual(r.index, [{ id: 'd', title: 'Never D, untitled.' }, { id: 'c', title: 'C' }, { id: 'b', title: 'B' }]);
  const many = Array.from({ length: MEMORY_RULES_LISTED + 5 }, (_, i) => rule(`r${i}`, `Rule ${i}.`, i, { title: `R${i}` }));
  assert.equal(rulesForTurn(many).index.length, MEMORY_RULES_LISTED);
  assert.deepEqual(rulesForTurn([entry('f', 'fact', 1)]), { pinned: [], index: [] });
});

test('memoryForTurn skips what the turn already carries whole (the pinned rules)', () => {
  const es = [rule('p', 'Deploy production only through the release script.', 1, { pinned: { by: 'b', at: 1 } }), entry('f', 'Deploy production needs the stack lock.', 2),
    ...Array.from({ length: 6 }, (_, i) => entry(`x${i}`, `Filler ${i}`, 10 + i))];
  assert.deepEqual(memoryForTurn(es, 'deploy production').map(e => e.id).sort(), ['f', 'p']);
  assert.deepEqual(memoryForTurn(es, 'deploy production', undefined, undefined, {}, new Set(['p'])).map(e => e.id), ['f']);
});

test('tagging pass: untitled rules are offered too, an item may bring only a title', () => {
  const es = [rule('r', 'Always ask.', 1, { tags: ['deploy'] }), rule('t', 'Titled.', 2, { title: 'T', tags: ['hub'] }), entry('f', 'Tagged fact.', 3, { tags: ['hub'] }), entry('u', 'Untagged.', 4)];
  assert.deepEqual(untagged(es).map(e => e.id), ['r', 'u']);
  const p = tagPrompt(untagged(es), ['hub']);
  assert.ok(p.includes('without a title') && p.includes('"kind":"rule"') && p.includes('"tags":["deploy"]'), p);
  assert.ok(!tagPrompt([es[3]], []).includes('without a title'));
  assert.deepEqual(tagItemsIn([{ id: 'r', title: ' Ask first ' }, { id: 'u', tags: ['hub'] }]), [{ id: 'r', tags: [], title: 'Ask first' }, { id: 'u', tags: ['hub'] }]);
  assert.deepEqual([tagItemsIn([{ id: 'r' }]), tagItemsIn([{ id: 'r', title: '' }]), tagItemsIn([{ id: 'r', title: 'x'.repeat(81) }])], [null, null, null]);
  assert.equal(untaggedCount(es), 2);
});

test('Memory view sections: facts / rules / skills, counts of what agents read, pending badge, pinned first, pin buttons', () => {
  const pinned = rule('p', 'Pinned.', 1, { pinned: { by: 'b', at: 1 } });
  const es = [entry('f1', 'F1', 5), entry('f2', 'F2', 6, { status: 'archived' }), pinned, rule('r', 'Newer rule.', 9), rule('q', 'Waiting.', 7, { status: 'pending' })];
  assert.deepEqual(sectionCounts(es), { facts: { n: 1, pending: 0 }, rules: { n: 2, pending: 1 }, skills: { n: 0, pending: 0 }, tags: { n: 0, pending: 0 } });
  assert.equal(defaultSection(es), 'rules');                               // only rules wait for a review
  assert.equal(defaultSection([...es, entry('f3', 'F3', 8, { status: 'pending' })]), 'facts');
  assert.deepEqual([ofSection(es, 'facts').map(e => e.id), ofSection(es, 'skills')], [['f1', 'f2'], []]);
  assert.deepEqual(shown(ofSection(es, 'rules'), 'published', '').map(e => e.id), ['p', 'r']); // pinned first, then the most recent
  assert.deepEqual(pinUsage(es), { used: 7, max: MEMORY_PINS_CHARS, n: 1 });
  assert.deepEqual([pinAction(es, es[3], true), pinAction(es, pinned, true), pinAction(es, es[3], false), pinAction(es, es[0], true), pinAction(es, es[4], true)],
    [{ pin: true, full: false }, { pin: false, full: false }, null, null, null]);
  const full = [rule('big', 'b'.repeat(MEMORY_PINS_CHARS - 5), 1, { pinned: { by: 'b', at: 1 } }), rule('r', 'Too long.', 2)];
  assert.deepEqual(pinAction(full, full[1], true), { pin: true, full: true });
  assert.deepEqual(shown([rule('t', 'Body', 1, { title: 'Token economy' })], 'published', 'economy').map(e => e.id), ['t']); // the title is searched
});
