import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goConvs, goKey, goMove, goStart, isGoTo, isMsgSearch, nameMatches, GO_ROWS, type GoCounts, type GoSel } from '../src/goto.ts';

const k = (key: string, m: Partial<{ altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...m });
const sel = (zone: GoSel['zone'], chip = 0, row = 0): GoSel => ({ zone, chip, row });
const all: GoCounts = { chips: 3, convs: 2, msg: true };

test('nameMatches / goConvs: every word, accents and case ignored, order kept, capped; nothing typed = all', () => {
  assert.ok(nameMatches('Relevés capteurs en double', 'releves DOUBLE'));
  assert.ok(!nameMatches('Relevés capteurs', 'releves cuve'));
  const items = ['Madrid : relevés', 'Build Android Madrid', 'Trace GPX', 'Pages madrid-dev'];
  assert.deepEqual(goConvs(items, 'mad', x => x), ['Madrid : relevés', 'Build Android Madrid', 'Pages madrid-dev']);
  assert.deepEqual(goConvs(items, '  ', x => x), items);
  assert.equal(goConvs(Array.from({ length: 50 }, (_, i) => `t${i}`), '', x => x).length, GO_ROWS);
});

test('goStart: on the given chip (clamped), else the first row, else the messages row', () => {
  assert.deepEqual(goStart(all, 1), sel('space', 1));
  assert.deepEqual(goStart(all, 7), sel('space', 2));
  assert.deepEqual(goStart({ chips: 0, convs: 2, msg: true }), sel('conv'));
  assert.deepEqual(goStart({ chips: 0, convs: 0, msg: true }), sel('msg'));
});

test('goMove: Tab / ⇧Tab walk the chips and wrap; from a row they come back on the chip kept', () => {
  assert.deepEqual(goMove(sel('space', 0), all, 'next'), sel('space', 1));
  assert.deepEqual(goMove(sel('space', 2), all, 'next'), sel('space', 0));
  assert.deepEqual(goMove(sel('space', 0), all, 'prev'), sel('space', 2));
  assert.deepEqual(goMove(sel('conv', 1, 1), all, 'next'), sel('space', 1, 1));
  assert.equal(goMove(sel('conv'), { chips: 0, convs: 2, msg: false }, 'next'), null);
});

test('goMove: ↓/↑ from the chips to the rows, the messages row last, and back', () => {
  let s = sel('space', 1);
  s = goMove(s, all, 'down')!; assert.deepEqual(s, sel('conv', 1, 0));
  s = goMove(s, all, 'down')!; assert.deepEqual(s, sel('conv', 1, 1));
  s = goMove(s, all, 'down')!; assert.deepEqual(s, sel('msg', 1, 1));
  assert.deepEqual(goMove(s, all, 'down'), s); // last: stays
  s = goMove(s, all, 'up')!; assert.deepEqual(s, sel('conv', 1, 1));
  s = goMove(goMove(s, all, 'up')!, all, 'up')!; assert.deepEqual(s, sel('space', 1, 0));
  assert.deepEqual(goMove(s, all, 'up'), s); // top: stays
  assert.deepEqual(goMove(sel('space'), { chips: 2, convs: 0, msg: true }, 'down'), sel('msg'));
  assert.deepEqual(goMove(sel('msg'), { chips: 2, convs: 0, msg: true }, 'up'), sel('space'));
});

test('goKey: Tab / ⇧Tab and bare ↑/↓ only; ←/→ and modified keys stay with the text field or the switcher', () => {
  assert.equal(goKey(k('Tab')), 'next');
  assert.equal(goKey(k('Tab', { shiftKey: true })), 'prev');
  assert.equal(goKey(k('ArrowDown')), 'down');
  assert.equal(goKey(k('ArrowUp')), 'up');
  for (const x of ['ArrowLeft', 'ArrowRight']) assert.equal(goKey(k(x)), null);
  assert.equal(goKey(k('Tab', { ctrlKey: true })), null); // the switcher's
  assert.equal(goKey(k('Tab', { altKey: true })), null);
  assert.equal(goKey(k('ArrowDown', { shiftKey: true })), null);
  assert.equal(goKey(k('ArrowUp', { metaKey: true })), null);
});

test('isGoTo / isMsgSearch: ⌘K vs ⌘⇧K (Ctrl off a Mac)', () => {
  assert.ok(isGoTo(k('k', { metaKey: true })) && isGoTo(k('k', { ctrlKey: true })));
  assert.ok(!isGoTo(k('K', { metaKey: true, shiftKey: true })));
  assert.ok(isMsgSearch(k('K', { metaKey: true, shiftKey: true })) && isMsgSearch(k('K', { ctrlKey: true, shiftKey: true })));
  assert.ok(!isMsgSearch(k('k', { metaKey: true })) && !isMsgSearch(k('k', { metaKey: true, shiftKey: true, altKey: true })));
});
