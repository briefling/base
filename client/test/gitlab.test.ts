import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitlabSave } from '../src/gitlabview.ts';

const cur = { base: 'https://gitlab.com', kind: 'project', name: '', user: 'u', scopes: ['api'], expiresAt: null, rotatedAt: null, repos: [], at: 0, by: 'b' } as const;

test('gitlabSave: team hub sends no base; token only when typed; bad lines and missing token stay on screen', () => {
  assert.deepEqual(gitlabSave({ token: ' glpat-x ', base: 'https://evil', repos: 'https://gitlab.com/a/b\na/b' }, false, null),
    { ok: true, frame: { token: 'glpat-x', repos: ['a/b'] } });
  assert.deepEqual(gitlabSave({ token: '', base: '', repos: 'a/b' }, false, null), { ok: false, err: 'token' });
  assert.deepEqual(gitlabSave({ token: '', base: '', repos: 'a/b' }, false, { ...cur, scopes: [...cur.scopes], repos: [] }), { ok: true, frame: { repos: ['a/b'] } });
  assert.deepEqual(gitlabSave({ token: 't', base: '', repos: 'https://github.com/a/b' }, false, null), { ok: false, err: 'repos', bad: 'https://github.com/a/b' });
});

test('gitlabSave: standalone sends the base, https only; another instance needs a new token', () => {
  assert.deepEqual(gitlabSave({ token: 't', base: 'http://git.corp', repos: '' }, true, null), { ok: false, err: 'base' });
  assert.deepEqual(gitlabSave({ token: 't', base: 'https://git.corp/', repos: 'https://git.corp/g/p' }, true, null), { ok: true, frame: { token: 't', base: 'https://git.corp', repos: ['g/p'] } });
  assert.deepEqual(gitlabSave({ token: '', base: 'https://git.corp', repos: '' }, true, { ...cur, scopes: [...cur.scopes], repos: [] }), { ok: false, err: 'token' });
});

test('gitlabSave: « disable SSL verification » sent only when it changes; another instance starts checked', () => {
  const on = { ...cur, scopes: [...cur.scopes], repos: [], base: 'https://git.corp', insecure: true as const };
  assert.deepEqual(gitlabSave({ token: 't', base: 'https://git.corp', repos: '', insecure: true }, true, null), { ok: true, frame: { token: 't', base: 'https://git.corp', insecure: true, repos: [] } });
  assert.deepEqual(gitlabSave({ token: '', base: 'https://git.corp', repos: '', insecure: true }, true, on), { ok: true, frame: { base: 'https://git.corp', repos: [] } });
  assert.deepEqual(gitlabSave({ token: '', base: 'https://git.corp', repos: '', insecure: false }, true, on), { ok: true, frame: { base: 'https://git.corp', insecure: false, repos: [] } });
  // a project URL of another instance than the one typed is refused before sending
  assert.deepEqual(gitlabSave({ token: 't', base: 'https://git.corp', repos: 'https://gitlab.com/g/p' }, true, null), { ok: false, err: 'repos', bad: 'https://gitlab.com/g/p' });
});
