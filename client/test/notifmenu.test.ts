// The bell's menu (client/src/notifmenu.ts): same conversation and same reason = one row with ×n, day headings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bubbleAt, notifDay, notifGroups } from '../src/notifmenu.ts';
import type { NotifItem } from '../../protocol/notiflog.ts';

const it = (id: string, x: Partial<NotifItem>): NotifItem => ({ id, at: 0, kind: 'turn', space: 's', title: 'T', read: false, ...x });

test('notifGroups: same thread and reason grouped under its latest, unread kept per id; other reasons, threads and kinds apart', () => {
  const items = [
    it('a', { thread: 't1' }), it('b', { kind: 'msg', thread: 't1', by: 'm' }), it('c', { thread: 't1', read: true }), it('d', { thread: 't1' }),
    it('e', { kind: 'radar' }), it('f', { kind: 'radar' }), it('g', { kind: 'memory', n: 3 }), it('h', { kind: 'memory', n: 2 }),
    it('i', { kind: 'memory', space: 's2' }), it('j', { kind: 'reminder', thread: 't1' }), it('k', { kind: 'reminder', thread: 't1' }), it('l', { thread: 't2' }),
  ];
  const g = notifGroups(items, i => i.read || i.id === 'd');
  assert.deepEqual(g.map(x => [x.item.id, x.ids, x.unread]), [
    ['a', ['a', 'c', 'd'], ['a']], ['b', ['b'], ['b']], ['e', ['e'], ['e']], ['f', ['f'], ['f']], ['g', ['g', 'h'], ['g', 'h']],
    ['i', ['i'], ['i']], ['j', ['j'], ['j']], ['k', ['k'], ['k']], ['l', ['l'], ['l']],
  ]);
});

test('bubbleAt: arrow on the bell\'s centre, the popover 8 px inside the window, the arrow clamped off the corners', () => {
  assert.deepEqual(bubbleAt({ left: 220, width: 30, bottom: 40 }, 1300), { x: 207, y: 50, ax: 28 });
  assert.deepEqual(bubbleAt({ left: 10, width: 30, bottom: 40 }, 1300), { x: 8, y: 50, ax: 17 });
  const right = bubbleAt({ left: 580, width: 30, bottom: 40 }, 600);
  assert.equal(right.x, 600 - 380 - 8); assert.equal(right.ax, 366, 'clamped 14 px from the right corner');
});

test('notifDay: today from local midnight, yesterday, earlier', () => {
  const now = new Date(2026, 10, 30, 10, 0).getTime();
  assert.equal(notifDay(new Date(2026, 10, 30, 0, 0).getTime(), now), 'today');
  assert.equal(notifDay(new Date(2026, 10, 29, 23, 59).getTime(), now), 'yesterday');
  assert.equal(notifDay(new Date(2026, 10, 29, 0, 0).getTime(), now), 'yesterday');
  assert.equal(notifDay(new Date(2026, 10, 28, 23, 59).getTime(), now), 'earlier');
});
