import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashOf, overflow, pushInfo, traceKey, traceText, winsInfo, TRACE_PREFIX } from '../src/notiftrace.ts';

test('winsInfo: count, then index, focused, visibility and route of each window', () => {
  assert.equal(winsInfo([]), '0');
  assert.equal(winsInfo([{ focused: false, visibilityState: 'hidden', url: 'https://b.example/#/s/t1' }, { focused: true, visibilityState: 'visible', url: 'https://b.example/' }]),
    '2 [0 f=0 hidden #/s/t1] [1 f=1 visible -]');
});

test('hashOf: the #/… part, - when none or empty', () => {
  assert.equal(hashOf('https://b.example/#/s/t1/m/m2'), '#/s/t1/m/m2');
  assert.equal(hashOf('https://b.example/'), '-');
  assert.equal(hashOf('https://b.example/#'), '-');
});

test('traceKey sorts by time then call order, overflow drops the oldest past max', () => {
  const ks = [traceKey(1_700_000_000_123, 2, 'page'), traceKey(1_700_000_000_123, 1, 'sw'), traceKey(999, 0, 'sw')].map(k => `https://b.example${k}`);
  assert.deepEqual(overflow(ks, 2), [`https://b.example${traceKey(999, 0, 'sw')}`]);
  assert.deepEqual(overflow([...ks, 'https://b.example/notif-target'], 3), [], 'the stored target is never a trace key');
  assert.ok(ks.every(k => k.includes(TRACE_PREFIX)));
});

test('traceText: oldest first, local time to the ms, source padded', () => {
  const at = new Date(2026, 10, 21, 9, 5, 7, 42).getTime();
  assert.equal(traceText([{ at: at + 1000, src: 'page', ev: 'open by message', info: 'routed' }, { at, src: 'sw', ev: 'click' }]),
    '09:05:07.042 sw   click\n09:05:08.042 page open by message routed');
});

test('pushInfo: one token per part, whose subscription without the id, hub unknown before a sync', () => {
  const base = { perm: 'granted', sub: true, owner: 'u1', me: 'u1', hub: 'on', bell: true, app: true, rev: 'abc', sw: 'abc' } as const;
  assert.equal(pushInfo(base), 'perm=granted sub=1 owner=me hub=on bell=on app=1 rev=abc sw=abc');
  assert.equal(pushInfo({ ...base, perm: 'default', sub: false, owner: null, hub: 'unsynced', bell: false, app: false, sw: 'none' }),
    'perm=default sub=0 owner=none hub=unsynced bell=off app=0 rev=abc sw=none');
  assert.equal(pushInfo({ ...base, owner: 'u2' }).includes('owner=other'), true);
  assert.equal(pushInfo({ ...base, me: '' }).includes('owner=set'), true, 'before the hub said who I am');
  assert.ok(!pushInfo({ ...base, owner: 'secret-sub-id', me: 'u1' }).includes('secret-sub-id'));
});
