import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { ghproject, attachProject } from '../src/ghproject.ts';
import { NOT_INSTALLED } from '../src/forge.ts';
import { parseProject, projectText } from '../../protocol/ghproject.ts';
import type { Deps } from '../src/router.ts';

test('protocol: a Project as typed (URL, view, org#n), user Projects told apart, junk refused', () => {
  assert.deepEqual(parseProject('https://github.com/orgs/MyTeslaMate/projects/2'), { owner: 'myteslamate', number: 2 });
  assert.deepEqual(parseProject(' https://github.com/orgs/acme/projects/12/views/3?layout=board '), { owner: 'acme', number: 12 });
  assert.deepEqual(parseProject('acme#3'), { owner: 'acme', number: 3 });
  assert.deepEqual(parseProject('acme 3'), { owner: 'acme', number: 3 });
  assert.equal(parseProject('https://github.com/users/bob/projects/1'), 'user');
  for (const bad of ['', 'acme', 'acme#0', 'acme#x', 'http://github.com/orgs/acme/projects/2', 'https://github.com.evil/orgs/a/projects/2', 'https://github.com/acme/app', '-bad#2'])
    assert.equal(parseProject(bad), null, bad);
  assert.equal(projectText({ owner: 'acme', number: 2 }), 'https://github.com/orgs/acme/projects/2');
});

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'joachim', 'sam'], trusted: ['blair'], admins: ['joachim'], defaultAgent: 'gaston', agents: ['gaston'],
    names: {}, version: 4, repos: ['Acme/app', 'other/x'], repoOrgs: ['acme'] };
  ms.admins.add('blair');
  ms.subs.civic = [{ connId: 'c-blair', kind: 'human', principal: 'blair' }];
  const jobs: any[] = [], sent: { to: string; f: any }[] = [];
  const reads: string[] = [];
  const forge = { project: async (owner: string, n: number) => {
    reads.push(`${owner}#${n}`);
    if (owner === 'noapp') throw new Error(NOT_INSTALLED);
    if (n === 404) throw new Error('github_project_not_found');
    return { id: 'P1', title: 'Product', url: `https://github.com/orgs/Acme/projects/${n}`, items: [], issues: [] };
  } };
  const deps = { store: ms.store, sender: { send: async (to: string, f: any) => { sent.push({ to, f }); return true } }, now: () => 1000, newId: () => 'id',
    queueGithub: async (j: any) => { jobs.push(j) } } as unknown as Deps;
  const replies: any[] = [];
  const send = async (who: string, f: any) => {
    replies.length = 0;
    try { await ghproject.human(deps, { kind: 'human', id: who }, { client_id: 'c1', space: 'civic', ...f }, async r => { replies.push(r); return true }, `c-${who}`); }
    catch (e: any) { replies.push({ type: 'error', code: e.code }) }
    return replies.at(-1);
  };
  const run = async () => { const j = jobs.shift(); return attachProject({ ...deps, forge } as any, j); };
  return { ms, deps, jobs, sent, reads, send, run };
}

test('ghproject: an admin attaches a Project; the GitHub Lambda checks it, writes it with INDEX/GITHUB, reads it once and answers', async () => {
  const w = world();
  assert.deepEqual(await w.send('blair', { type: 'ghproject.get' }), { v: 2, type: 'ghproject.state', client_id: 'c1', space: 'civic', project: null });
  assert.equal(await w.send('blair', { type: 'ghproject.save', owner: 'acme', number: 2 }), undefined, 'queued, answered by the job');
  assert.deepEqual(w.jobs, [{ kind: 'ghproject', space: 'civic', by: 'blair', conn: 'c-blair', client_id: 'c1', owner: 'acme', number: 2 }]);
  assert.equal(await w.run(), 'attached');
  assert.deepEqual(w.ms.spaces.civic.github, { owner: 'Acme', project: 2, repos: ['Acme/app'] }, "GitHub's spelling of the org; this org's repos only");
  assert.equal(w.ms.spaces.civic.version, 4, 'the Settings form stays valid');
  assert.ok(w.ms.ghIndex.has('civic'), 'the poller reads it now');
  assert.deepEqual(w.reads, ['acme#2', 'Acme#2'], 'checked, then read once by the poll');
  assert.ok(w.sent.some(x => x.f.event === 'github.updated'), 'the Board fills in at once');
  const st = w.sent.find(x => x.f.type === 'ghproject.state')!;
  assert.equal(st.to, 'c-blair');
  assert.deepEqual(st.f.project, { owner: 'Acme', number: 2, title: 'Product', url: 'https://github.com/orgs/Acme/projects/2', at: 1000 });
  assert.deepEqual((await w.send('joachim', { type: 'ghproject.get' })).project.title, 'Product');
});

test('ghproject: refusals — rights, orgs of repoOrgs for a space admin, bad input, module off, check failures, board driver', async () => {
  const w = world();
  assert.equal((await w.send('sam', { type: 'ghproject.get' })).code, 'forbidden', 'a plain member');
  assert.equal((await w.send('joachim', { type: 'ghproject.save', owner: 'evil', number: 1 })).code, 'forbidden', 'space admin: an org not validated');
  assert.equal(await w.send('joachim', { type: 'ghproject.save', owner: 'Acme', number: 2 }), undefined, 'space admin: a validated org (any case)');
  assert.equal(w.jobs.at(-1).owner, 'acme');
  for (const bad of [{ owner: 'acme', number: 0 }, { owner: 'acme', number: 1.5 }, { owner: '../x', number: 1 }, { owner: 'acme', number: '2' }])
    assert.equal((await w.send('blair', { type: 'ghproject.save', ...bad })).code, 'bad_project', JSON.stringify(bad));
  w.jobs.length = 0;
  await w.send('blair', { type: 'ghproject.save', owner: 'noapp', number: 1 });
  assert.equal(await w.run(), 'github_not_installed');
  await w.send('blair', { type: 'ghproject.save', owner: 'acme', number: 404 });
  assert.equal(await w.run(), 'ghproject_not_found');
  assert.equal(w.ms.spaces.civic.github, undefined, 'nothing written');
  assert.deepEqual(w.sent.filter(x => x.f.type === 'error').map(x => [x.to, x.f.ref]), [['c-blair', 'c1'], ['c-blair', 'c1']]);
  // rights checked again in the job: the admin lost the role meanwhile
  await w.send('joachim', { type: 'ghproject.save', owner: 'acme', number: 2 });
  w.ms.spaces.civic.admins = [];
  assert.equal(await w.run(), 'forbidden');
  w.ms.spaces.civic.github = { owner: 'acme', project: 2, repos: [] }; w.ms.spaces.civic.driver = 'board';
  assert.equal((await w.send('blair', { type: 'ghproject.delete' })).code, 'board_driver');
  w.ms.spaces.civic.driver = 'briefling'; w.ms.ghIndex.add('civic');
  assert.deepEqual((await w.send('blair', { type: 'ghproject.delete' })).project, null);
  assert.equal(w.ms.spaces.civic.github, undefined); assert.ok(!w.ms.ghIndex.has('civic'));
  w.ms.spaces.civic.modulesOff = ['board'];
  assert.equal((await w.send('blair', { type: 'ghproject.get' })).code, 'module_off');
  delete w.ms.spaces.civic.modulesOff;
  const noq = { ...w.deps, queueGithub: undefined } as unknown as Deps;
  await assert.rejects(ghproject.human(noq, { kind: 'human', id: 'blair' }, { type: 'ghproject.save', client_id: 'c', space: 'civic', owner: 'acme', number: 2 }, async () => true, 'c'), /github_off/);
});
