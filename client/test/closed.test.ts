process.env.TZ = 'Europe/Paris'; // local days and weeks: a fixed zone with a DST change
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, closures, dayKey, grouped, level, openByDefault, perDay, startOfDay, timeline, weekOf } from '../src/closed.ts';
import type { PublicThread } from '../../protocol/frames.ts';

const at = (s: string) => new Date(s).getTime(); // local time (no Z)
const th = (id: string, extra: Record<string, unknown>) => ({ id, space: 's', kind: 'thread', state: 'done', updatedAt: 0, version: 1, ...extra }) as unknown as PublicThread;

test('weeks start on local Monday, days are local, across the DST change', () => {
  assert.equal(dayKey(weekOf(at('2026-12-02T10:00'))), '2026-11-30');      // Wednesday → Monday
  assert.equal(dayKey(weekOf(at('2026-11-30T00:00'))), '2026-11-30');      // Monday midnight is its own week
  assert.equal(dayKey(weekOf(at('2026-12-06T23:59'))), '2026-11-30');      // Sunday night still that week
  assert.equal(dayKey(at('2026-12-02T23:30')), '2026-12-02', 'local day, not UTC');
  // 25 Oct 2026: clocks go back, that day lasts 25 h
  assert.equal(dayKey(addDays(at('2026-10-24T00:00'), 1)), '2026-10-25');
  assert.equal(dayKey(addDays(at('2026-10-25T00:00'), 1)), '2026-10-26');
  assert.equal(dayKey(weekOf(at('2026-10-27T12:00'))), '2026-10-26');
  assert.equal(new Date(startOfDay(at('2026-10-25T23:00'))).getHours(), 0);
});

test('closures: the hub\'s list, overridden by the loaded threads as they are now', () => {
  const hub: [string, number, number][] = [['a', 10, 1], ['reopened', 20, 2], ['old', 5, 0.5]];
  const loaded = [th('reopened', { state: 'calm' }), th('new', { closedAt: 30, usage: { usd: 3 } }), th('x', { space: 'o', closedAt: 1 }),
    th('agent', { state: 'calm', outcome: { kind: 'done', at: 40 }, updatedAt: 99 }), th('arch', { kind: 'topic', state: 'calm', archived: { by: 'b', at: 50 } }),
    th('topic', { kind: 'topic', state: 'done' })];
  const c = closures(hub, loaded, 's');
  assert.deepEqual([...c].sort((x, y) => x[0] < y[0] ? -1 : 1), [['a', { at: 10, usd: 1 }], ['agent', { at: 40, usd: 0 }], ['arch', { at: 50, usd: 0 }],
    ['new', { at: 30, usd: 3 }], ['old', { at: 5, usd: 0.5 }]]);
  assert.equal(closures(null, [], 's').size, 0, 'before the hub answers');
});

test('timeline: 12 weeks, newest first, 7 days each with count and spend, future days marked', () => {
  const now = at('2026-12-02T10:00');
  const days = perDay([{ at: at('2026-12-02T09:00'), usd: 1 }, { at: at('2026-12-02T08:00'), usd: 0.5 }, { at: at('2026-11-23T12:00'), usd: 2 },
    { at: at('2026-09-01T12:00'), usd: 9 }]);
  const tl = timeline(now, days);
  assert.equal(tl.length, 12);
  assert.equal(dayKey(tl[0].start), '2026-11-30');
  assert.equal(dayKey(tl[11].start), '2026-09-14');
  assert.ok(tl.every(w => w.days.length === 7));
  assert.deepEqual({ n: tl[0].n, usd: tl[0].usd }, { n: 2, usd: 1.5 });
  assert.deepEqual(tl[0].days.map(d => d.future), [false, false, false, true, true, true, true]);
  assert.equal(tl[1].days[0].n, 1);
  assert.equal(tl.reduce((a, w) => a + w.n, 0), 3, 'before the 12 weeks: not shown');
});

test('level: 0 for none, 1 to 4 relative to the busiest day', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 7].map(n => level(n, 4)), [0, 1, 2, 3, 4, 4]);
  assert.equal(level(1, 7), 1);
  assert.equal(level(1, 0), 4);
});

test('grouped: weeks then days, newest first; the current and previous weeks unfolded by default', () => {
  const items = ['2026-12-02T09:00', '2026-12-02T08:00', '2026-11-30T12:00', '2026-11-28T12:00', '2026-11-10T12:00'].map(at);
  const g = grouped(items, x => x);
  assert.deepEqual(g.map(w => [dayKey(w.start), w.days.map(d => [d.key, d.items.length])]),
    [['2026-11-30', [['2026-12-02', 2], ['2026-11-30', 1]]], ['2026-11-23', [['2026-11-28', 1]]], ['2026-11-09', [['2026-11-10', 1]]]]);
  const now = at('2026-12-02T10:00');
  assert.deepEqual(g.map(w => openByDefault(w.start, now)), [true, true, false]);
});
