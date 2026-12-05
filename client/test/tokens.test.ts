import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveTokens, readTokens, clearTokens, loginOf, nameFromLogin, TK, RK, type Store } from '../src/tokens.ts';

const mem = (): Store & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: k => { m.delete(k); } };
};

test('the refresh token goes to local storage, the access token stays in the session', () => {
  const s = mem(), l = mem();
  saveTokens(s, l, { access: 'A', refresh: 'R', exp: 100 });
  assert.deepEqual(JSON.parse(s.m.get(TK)!), { access: 'A', exp: 100 });
  assert.deepEqual(JSON.parse(l.m.get(RK)!), { refresh: 'R' });
  assert.deepEqual(readTokens(s, l), { access: 'A', exp: 100, refresh: 'R' });
});

test('after the app was killed (session wiped) only the refresh token comes back, to be refreshed', () => {
  const s = mem(), l = mem();
  saveTokens(s, l, { access: 'A', refresh: 'R', exp: 100 });
  const killed = mem();
  assert.deepEqual(readTokens(killed, l), { access: '', exp: 0, refresh: 'R' });
});

test('a session opened by the former Cognito page (hosted mark) keeps working as a plain one', () => {
  const s = mem(), l = mem();
  s.setItem(TK, JSON.stringify({ access: 'A', exp: 100, hosted: true }));
  l.setItem(RK, JSON.stringify({ refresh: 'R', hosted: true }));
  assert.deepEqual(readTokens(s, l), { access: 'A', exp: 100, refresh: 'R' });
  assert.deepEqual(readTokens(mem(), l), { access: '', exp: 0, refresh: 'R' });
  saveTokens(s, l, { access: 'B', exp: 200 }); // after a refresh: the mark is gone from the session entry
  assert.deepEqual(JSON.parse(s.m.get(TK)!), { access: 'B', exp: 200 });
});

test('a refresh without a new refresh token keeps the stored one', () => {
  const s = mem(), l = mem();
  saveTokens(s, l, { access: 'A', refresh: 'R', exp: 100 });
  saveTokens(s, l, { access: 'B', exp: 200 });
  assert.deepEqual(readTokens(s, l), { access: 'B', exp: 200, refresh: 'R' });
});

test('a session entry written before the split (refresh inside) still works', () => {
  const s = mem(), l = mem();
  s.setItem(TK, JSON.stringify({ access: 'A', refresh: 'OLD', exp: 100 }));
  assert.deepEqual(readTokens(s, l), { access: 'A', exp: 100, refresh: 'OLD' });
});

test('nothing stored, garbage or an empty refresh token: signed out', () => {
  const s = mem(), l = mem();
  assert.equal(readTokens(s, l), null);
  l.setItem(RK, '{not json'); assert.equal(readTokens(s, l), null);
  l.setItem(RK, JSON.stringify({ refresh: '' })); assert.equal(readTokens(s, l), null);
});

test('clear forgets both, and storage that throws never breaks sign-in', () => {
  const s = mem(), l = mem();
  saveTokens(s, l, { access: 'A', refresh: 'R', exp: 100 });
  clearTokens(s, l);
  assert.equal(readTokens(s, l), null);
  const off: Store = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); }, removeItem: () => { throw new Error('off'); } };
  saveTokens(s, off, { access: 'A', refresh: 'R', exp: 100 });
  assert.deepEqual(readTokens(s, off), { access: 'A', exp: 100 });
  clearTokens(off, off);
});

test('loginOf: the address of the token (Cognito username or OIDC email), null otherwise', () => {
  const jwt = (p: object) => 'h.' + btoa(JSON.stringify(p)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_') + '.s';
  assert.equal(loginOf(jwt({ sub: 'a1', username: 'ana@example.org' })), 'ana@example.org');
  assert.equal(loginOf(jwt({ sub: 'a1', email: 'ana@example.org', username: 'x' })), 'ana@example.org');
  assert.equal(loginOf(jwt({ sub: 'a1', username: 'a2454444-50f1' })), null); // a pool whose user name is not the address
  assert.equal(loginOf(''), null);
  assert.equal(loginOf('not.a-jwt.x'), null);
});

test('nameFromLogin: the part before @, cut on . _ - +, words capitalised; empty when nothing usable', () => {
  assert.equal(nameFromLogin('ana.lopez@example.org'), 'Ana Lopez');
  assert.equal(nameFromLogin('zoe@example.org'), 'Zoe');
  assert.equal(nameFromLogin('jean-luc_b+tag@example.org'), 'Jean Luc B Tag');
  assert.equal(nameFromLogin('élodie@example.org'), 'Élodie');
  assert.equal(nameFromLogin(null), '');
  assert.equal(nameFromLogin('@x'), '');
});
