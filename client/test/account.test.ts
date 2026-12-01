import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountTabs } from '../src/accountview.ts';

test('My account: the « My agents » tab only for whoever may invite an agent, in this order', () => {
  assert.deepEqual(accountTabs(true), ['profile', 'agents', 'prefs', 'logout']);
  assert.deepEqual(accountTabs(false), ['profile', 'prefs', 'logout']);
});
