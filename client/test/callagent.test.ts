import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message, Person } from '../../protocol/frames.ts';
import { agentCalled, callPicks, soloSpace } from '../src/callagentview.ts';

const P = (id: string, name: string, kind: Person['kind'] = 'agent', gone?: boolean): Person => ({ id, name, kind, ...(gone ? { gone } : {}) });
const people = [P('me', 'Nadia', 'human'), P('marcel', 'marcel'), P('gustave', 'gustave'), P('kiki', 'kiki'), P('radar', 'radar'), P('old', 'old', 'agent', true)];
const agents = people.filter(p => p.kind === 'agent');
type M = Pick<Message, 'author' | 'text' | 'deleted'>;
const hu = (text: string, deleted = false): M => ({ author: { kind: 'human', id: 'me' }, text, ...(deleted ? { deleted: true } : {}) } as M);
const ids = (xs: Person[]) => xs.map(p => p.id);

test('called: a human @mention of an agent (any case, accents ignored), or an agent message', () => {
  assert.equal(agentCalled([hu('petit retour ui')], agents), false);
  assert.equal(agentCalled([hu('petit retour'), hu('@Marcel tu regardes ?')], agents), true);
  assert.equal(agentCalled([{ author: { kind: 'agent', id: 'kiki' }, text: 'ok' } as M], agents), true);
});

test('not called: a mention of a human, of an unknown name, or in a deleted message; system lines do not count', () => {
  assert.equal(agentCalled([hu('@Nadia tu vois ?'), hu('@personne')], agents), false);
  assert.equal(agentCalled([hu('@marcel', true)], agents), false);
  assert.equal(agentCalled([{ author: { kind: 'system', id: 'hub' }, text: '@marcel' } as M], agents), false);
});

test('picks: recently mentioned agents first, then the topic agent, then by name; humans and former agents left out', () => {
  assert.deepEqual(ids(callPicks(people, [], null)), ['gustave', 'kiki', 'marcel']);
  assert.deepEqual(ids(callPicks(people, [], 'radar')), ['radar', 'gustave', 'kiki']);
  assert.deepEqual(ids(callPicks(people, ['me', 'kiki', 'old', 'radar'], 'marcel')), ['kiki', 'radar', 'marcel']);
  assert.deepEqual(ids(callPicks(people, ['radar', 'kiki', 'gustave', 'marcel'], 'marcel')), ['radar', 'kiki', 'gustave']);
});

test('solo space (one agent, me as the only human): the agent wakes anyway, nothing to call', () => {
  assert.equal(soloSpace([P('me', 'Nadia', 'human'), P('marcel', 'marcel')], 'me'), true);
  assert.equal(soloSpace([P('me', 'Nadia', 'human'), P('marcel', 'marcel'), P('old', 'old', 'agent', true), P('ex', 'Ex', 'human', true)], 'me'), true);
  assert.equal(soloSpace([P('me', 'Nadia', 'human'), P('u1', 'Hugo', 'human'), P('marcel', 'marcel')], 'me'), false);
  assert.equal(soloSpace(people, 'me'), false);
});

test('picks: fewer agents than 3 gives fewer buttons, none gives none', () => {
  assert.deepEqual(ids(callPicks([P('me', 'Nadia', 'human'), P('marcel', 'marcel')], [], 'marcel')), ['marcel']);
  assert.deepEqual(callPicks([P('me', 'Nadia', 'human')], [], null), []);
});
