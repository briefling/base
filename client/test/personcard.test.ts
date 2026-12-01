import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD_MAX, involves, places, RECENT_MS, type PlacesOpts } from '../src/personcard.ts';
import type { PublicThread } from '../../protocol/frames.ts';

const NOW = 1_790_000_000_000, H = 3_600_000;
const th = (id: string, agoMs: number, extra: Partial<PublicThread> = {}): PublicThread =>
  ({ id, space: 'here', title: id, owner: 'milan', kind: 'thread', state: 'calm', updatedAt: NOW - agoMs, version: 1, ...extra });
const opts: PlacesOpts = { space: 'here', now: NOW, finished: f => f.state === 'done' || !!f.archived, running: f => f.state === 'run' };
const ids = (l: PublicThread[]) => l.map(f => f.id);
const NADIA = { id: 'u-nadia', kind: 'human' as const }, MILAN = { id: 'milan', kind: 'agent' as const };

test('an agent is where it is in charge, active as a guest, or the opener of its own topic', () => {
  assert.ok(involves(th('a', 0), MILAN));
  assert.ok(involves(th('b', 0, { owner: 'bernard', working: ['milan'] }), MILAN));
  assert.ok(involves(th('c', 0, { owner: 'bernard', author: 'milan', authorAgent: true }), MILAN));
  assert.ok(!involves(th('d', 0, { owner: 'bernard' }), MILAN));
  // A human id equal to the agent's name does not count as the agent.
  assert.ok(!involves(th('e', 0, { owner: 'bernard', author: 'milan' }), MILAN));
});

test('a human is where they opened, wrote or were mentioned; never as an agent-opened topic author', () => {
  assert.ok(involves(th('a', 0, { author: 'u-nadia' }), NADIA));
  assert.ok(involves(th('b', 0, { people: ['u-x', 'u-nadia'] }), NADIA));
  assert.ok(involves(th('c', 0, { mentioned: ['u-nadia'] }), NADIA));
  assert.ok(!involves(th('d', 0, { author: 'u-nadia', authorAgent: true }), NADIA));
  assert.ok(!involves(th('e', 0, { owner: 'u-nadia' }), NADIA));
});

test('open and recent: current space first, then the latest; finished only within 14 days; General left out', () => {
  const all = [
    th('old-open', 40 * 24 * H, { author: 'u-nadia' }),
    th('other-new', 1 * H, { space: 'there', people: ['u-nadia'] }),
    th('here-new', 2 * H, { people: ['u-nadia'] }),
    th('here-done', 3 * H, { people: ['u-nadia'], state: 'done' }),
    th('archived', 4 * H, { people: ['u-nadia'], archived: { by: 'u-x', at: NOW } }),
    th('done-old', RECENT_MS + H, { people: ['u-nadia'], state: 'done' }),
    th('general', 0, { general: true, people: ['u-nadia'] }),
    th('not-mine', 0),
  ];
  const p = places(all, NADIA, opts);
  assert.deepEqual(ids(p.open), ['here-new', 'old-open', 'other-new']);
  assert.deepEqual(ids(p.recent), ['here-done', 'archived']);
  assert.deepEqual(p.working, []);
});

test('at most CARD_MAX rows per section', () => {
  const all = Array.from({ length: 9 }, (_, i) => th(`t${i}`, i * H));
  assert.equal(places(all, MILAN, opts).open.length, CARD_MAX);
});

test('working: where the agent runs right now, in charge or as a guest', () => {
  const all = [th('calm', 0), th('mine-run', 2 * H, { state: 'run' }), th('guest-run', H, { owner: 'bernard', working: ['milan'], state: 'run' }),
    th('other-run', 0, { owner: 'bernard', state: 'run' })];
  assert.deepEqual(ids(places(all, MILAN, opts).working), ['guest-run', 'mine-run']);
});
