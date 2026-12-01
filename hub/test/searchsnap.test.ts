import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeDelta, nextSnapshot, resumable, snapshotDue, lastMidnight, SNAPSHOT_OVERLAP_MS, TOMBSTONE_TTL_S, type DeltaRow, type Snapshot } from '../src/searchsnap.ts';
import type { SearchMessage } from '../src/router.ts';

const m = (id: string, text: string, thread = 't1'): SearchMessage => ({ id, thread, author: { kind: 'human', id: 'blair' }, type: 'text', text, at: 1 });
const d = (id: string, text: string, wt: number, extra: Partial<DeltaRow> = {}): DeltaRow => ({ ...m(id, text), wt, ...extra });
const snap = (messages: SearchMessage[], cutoff = 100): Snapshot => ({ v: 1, space: 's', cutoff, messages });

test('mergeDelta: an edit replaces the snapshot text, a new message is added, by id order', () => {
  const r = mergeDelta([m('b', 'old'), m('a', 'keep')], [d('b', 'new', 5), d('c', 'added', 6)]);
  assert.deepEqual(r.map(x => [x.id, x.text]), [['a', 'keep'], ['b', 'new'], ['c', 'added']]);
});

test('mergeDelta: a tombstone removes, the latest write wins whatever the read order', () => {
  assert.deepEqual(mergeDelta([m('a', 'x')], [d('a', '', 9, { gone: true })]), []);
  // re-created after the deletion (same id never happens, but order by wt must hold)
  assert.deepEqual(mergeDelta([], [d('a', 'v2', 8), d('a', 'v1', 7)]).map(x => x.text), ['v2']);
  assert.deepEqual(mergeDelta([], [d('a', 'back', 10), d('a', '', 9, { gone: true })]).map(x => x.text), ['back']);
});

test('mergeDelta: the same id in two threads is two messages', () => {
  const r = mergeDelta([m('x', 'one', 't1'), m('x', 'two', 't2')], [d('x', '', 5, { thread: 't2', gone: true })]);
  assert.deepEqual(r.map(x => [x.thread, x.text]), [['t1', 'one']]);
});

test('mergeDelta: delta rows lose their index attributes', () => {
  const [x] = mergeDelta([], [d('a', 'hi', 5, { files: [{ id: 'f', name: 'n.pdf', mime: 'application/pdf', size: 3 }] } as any)]);
  assert.deepEqual(Object.keys(x).sort(), ['at', 'author', 'files', 'id', 'text', 'thread', 'type']);
});

test('nextSnapshot: nothing written up to midnight (idle space, or only the overlap re-read) = no write', () => {
  const prev = snap([m('a', 'x')]);
  assert.equal(nextSnapshot('s', prev, [], new Set(['t1']), 1_000_000), null);
  assert.equal(nextSnapshot('s', prev, [d('b', 'today', 1_000_001)], new Set(['t1']), 1_000_000), null, 'after midnight: left to the delta');
  assert.equal(nextSnapshot('s', prev, [d('a', 'x', 101)], new Set(['t1']), 1_000_000), null);
});

test('nextSnapshot: folds what was written up to midnight; cutoff = midnight minus the overlap; erased, emptied and deleted-thread messages dropped', () => {
  const prev = snap([m('a', 'x'), m('b', 'y', 'gone-thread')]);
  const n = nextSnapshot('s', prev, [d('c', 'z', 200), d('e', '', 201), d('f', 'after', 1_000_001)], new Set(['t1']), 1_000_000)!;
  assert.equal(n.cutoff, 1_000_000 - SNAPSHOT_OVERLAP_MS);
  assert.deepEqual(n.messages.map(x => x.id), ['a', 'c']);
});

test('nextSnapshot: first snapshot of a space is written even when empty', () => {
  assert.deepEqual(nextSnapshot('s', null, [], new Set(), 500_000)?.messages, []);
});

test('snapshotDue: none yet, or a cutoff before last midnight', () => {
  const mid = 1_000_000_000;
  assert.equal(snapshotDue(null, mid), true);
  assert.equal(snapshotDue(snap([], mid - SNAPSHOT_OVERLAP_MS), mid), false, 'made this morning');
  assert.equal(snapshotDue(snap([], mid - 86_400_000 - SNAPSHOT_OVERLAP_MS), mid), true, 'made yesterday');
});

test('lastMidnight: midnight UTC', () => {
  assert.equal(lastMidnight(Date.parse('2026-11-21T07:30:00.123Z')), Date.parse('2026-11-21T00:00:00Z'));
  assert.equal(lastMidnight(Date.parse('2026-11-21T00:00:00Z')), Date.parse('2026-11-21T00:00:00Z'));
  assert.equal(lastMidnight(Date.parse('2026-11-20T23:59:59.999Z')), Date.parse('2026-11-20T00:00:00Z'));
});

test('nextSnapshot: every message carries its folded text, a delta row never does', () => {
  const n = nextSnapshot('s', null, [d('a', 'Évènement', 5)], new Set(['t1']), 1_000_000)!;
  assert.equal(n.messages[0].folded, 'evenement');
  assert.equal(mergeDelta(n.messages, [d('a', 'Été', 6)])[0].folded, undefined, 'an edit after the snapshot: the router folds it');
});
