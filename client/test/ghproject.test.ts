import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectSave } from '../src/ghprojectview.ts';

test('projectSave: the URL or org#n becomes owner + number; a user Project and junk stay on screen', () => {
  assert.deepEqual(projectSave('https://github.com/orgs/MyTeslaMate/projects/2'), { ok: true, owner: 'myteslamate', number: 2 });
  assert.deepEqual(projectSave('acme#7'), { ok: true, owner: 'acme', number: 7 });
  assert.deepEqual(projectSave('https://github.com/users/bob/projects/1'), { ok: false, err: 'gp_user' });
  assert.deepEqual(projectSave('MyTeslaMate/app'), { ok: false, err: 'gp_bad' });
});
