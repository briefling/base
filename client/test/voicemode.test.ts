import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arm, disarm, followStep, newFollow, sentVoice } from '../src/voicemode.ts';

const fids = (items: { fid: string }[]) => items.map(i => i.fid);

test('only the agent audio is played: a reply without audio stays silent, its text is never read', () => {
  const f = newFollow(); arm(f, ['old', 'mine']);
  assert.deepEqual(followStep(f, { id: 'r1', audio: [] }), [], 'text only: nothing (no OS voice any more)');
  assert.deepEqual(fids(followStep(f, { id: 'r2', audio: ['a1'] })), ['a1']);
});

test('the « 🎙️ "…" » transcript line is never read (no text is)', () => {
  const f = newFollow(); arm(f, ['mine']);
  // whatever its author, a message without an audio file gives nothing to play
  assert.deepEqual(followStep(f, { id: 'tr', audio: [] }), []);
});

test('each audio note plays once, even when its message is updated', () => {
  const f = newFollow(); arm(f, ['mine']);
  assert.deepEqual(fids(followStep(f, { id: 'r1', audio: ['a1'] })), ['a1']);
  assert.deepEqual(followStep(f, { id: 'r1', audio: ['a1'] }), [], 'same note again');
  assert.deepEqual(fids(followStep(f, { id: 'r1', audio: ['a1', 'a2'] })), ['a2'], 'a second note in the same message');
});

test('a message already there at the anchor (edited later) plays nothing', () => {
  const f = newFollow(); arm(f, ['old', 'mine']);
  assert.deepEqual(followStep(f, { id: 'old', audio: ['a0'] }), []);
});

test('not armed or disarmed (barge-in): nothing plays', () => {
  const f = newFollow();
  assert.deepEqual(followStep(f, { id: 'r1', audio: ['a1'] }), [], 'not armed');
  arm(f, ['mine']); disarm(f);
  assert.deepEqual(followStep(f, { id: 'r2', audio: ['a2'] }), [], 'disarmed');
  arm(f, ['mine', 'r2']);
  assert.deepEqual(fids(followStep(f, { id: 'r3', audio: ['a2'] })), ['a2'], 'a new post re-arms: played set reset');
});

test('sentVoice: a recording made in the app turns the mode on, a dropped mp3 does not', () => {
  assert.equal(sentVoice([{ name: 'audio-2026-11-24-1930.webm' }]), true);
  assert.equal(sentVoice([{ name: 'audio-2026-11-24-1930.m4a' }, { name: 'x.png' }]), true);
  assert.equal(sentVoice([{ name: 'song.mp3' }]), false);
  assert.equal(sentVoice(undefined), false);
});
