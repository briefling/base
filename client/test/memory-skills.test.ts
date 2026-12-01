// Skills section of the Memory view (client/src/memory.ts): counts, opening section, buttons, list, live updates,
// the skills part of « Import from repo ». The hub checks every decision again (hub/test/router.test.ts « skills »).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MemoryEntry } from '../../protocol/memory.ts';
import type { SpaceSkill } from '../../protocol/skills.ts';
import { defaultSection, sectionCounts, skillActionsOf, skillChanges, skillReplaced, skillsImportNotice, skillsShown, upsertSkill } from '../src/memory.ts';

const sk = (id: string, name: string, status: SpaceSkill['status'], at: number, extra: Partial<SpaceSkill> = {}): SpaceSkill =>
  ({ id, space: 's', name, description: `How to ${name}`, text: `# ${name}\n\n1. step`, sources: ['this thread'], author: 'milan', thread: 't', by: 'blair', at, status, version: 1, ...extra });
const fact = (id: string, status: MemoryEntry['status']): MemoryEntry =>
  ({ id, space: 's', text: 'F', kind: 'fact', sources: ['s'], author: 'milan', thread: 't', by: 'blair', at: 1, status, gate: 'ok', version: 1 });

test('skills: the section counts what agents read and what waits; the view opens on Skills only when nothing else waits', () => {
  const skills = [sk('a', 'deploy', 'published', 1), sk('b', 'deploy', 'pending', 2), sk('c', 'e2e', 'pending', 3), sk('d', 'old', 'archived', 0)];
  assert.deepEqual(sectionCounts([fact('f', 'published')], skills).skills, { n: 1, pending: 2 });
  assert.deepEqual(sectionCounts([fact('f', 'published')]).skills, { n: 0, pending: 0 }, 'not loaded yet');
  assert.equal(defaultSection([fact('f', 'published')], skills), 'skills');
  assert.equal(defaultSection([fact('f', 'pending')], skills), 'facts', 'memory entries first');
  assert.equal(defaultSection([fact('f', 'published')], [sk('a', 'deploy', 'published', 1)]), 'facts');
});

test('skills: buttons follow the hub (reviewers approve or reject a new one, a trusted human an update, archive and restore)', () => {
  const pub = sk('a', 'deploy', 'published', 1), upd = sk('b', 'deploy', 'pending', 2, { replaces: 'a' }), neu = sk('c', 'e2e', 'pending', 3);
  const all = [pub, upd, neu];
  assert.deepEqual(skillActionsOf(all, neu, true, false), ['approve', 'reject']);
  assert.deepEqual(skillActionsOf(all, upd, true, false), ['reject'], 'approving an update archives the published one: trusted');
  assert.deepEqual(skillActionsOf(all, upd, true, true), ['approve', 'reject']);
  assert.deepEqual(skillActionsOf(all, neu, false, false), [], 'a member who is no reviewer');
  assert.deepEqual([skillActionsOf(all, pub, true, false), skillActionsOf(all, pub, true, true)], [[], ['archive']]);
  assert.deepEqual(skillActionsOf(all, sk('d', 'x', 'archived', 0), true, true), ['restore']);
  // a rejected proposal of a name now published: approving it would replace that one, so trusted only
  const rej = sk('e', 'deploy', 'rejected', 4);
  assert.deepEqual([skillActionsOf(all, rej, true, false), skillActionsOf(all, rej, true, true)], [[], ['approve']]);
  assert.equal(skillReplaced(all, rej)?.id, 'a', 'found by name when `replaces` is absent');
  assert.equal(skillReplaced(all, pub), undefined);
});

test('skills: a tab lists its versions newest first, filtered on name, description, text and sources (accents folded)', () => {
  const all = [sk('a', 'deploy', 'pending', 1), sk('b', 'e2e', 'pending', 3, { text: 'Lancer les étapes' }), sk('c', 'old', 'archived', 2)];
  assert.deepEqual(skillsShown(all, 'pending', '').map(s => s.id), ['b', 'a']);
  assert.deepEqual(skillsShown(all, 'pending', 'etapes').map(s => s.id), ['b']);
  assert.deepEqual(skillsShown(all, 'pending', 'how deploy').map(s => s.id), ['a']);
  assert.deepEqual(skillsShown(all, 'archived', '').map(s => s.id), ['c']);
});

test('skills: a live update replaces a version only when newer; a new one goes first', () => {
  const all = [sk('a', 'deploy', 'pending', 1)];
  assert.equal(upsertSkill(all, { ...all[0], status: 'published', version: 2 })[0].status, 'published');
  assert.equal(upsertSkill(all, { ...all[0], status: 'rejected', version: 1 }), all, 'same version: unchanged');
  assert.deepEqual(upsertSkill(all, sk('b', 'e2e', 'pending', 2)).map(s => s.id), ['b', 'a']);
});

test('skills: an update shows its changed lines against the published text', () => {
  const c = skillChanges('# Deploy\n1. npm run deploy', '# Deploy\n1. npm run deploy\n2. npm run e2e');
  assert.deepEqual([c.added, c.removed, c.lines.filter(l => l.op !== '=').map(l => l.text)], [1, 0, ['2. npm run e2e']]);
});

test('skills import: the notice of the skills part (proposed, full, error, nothing read)', () => {
  assert.deepEqual(skillsImportNotice({ added: 2, existing: 1, failed: [{}] }), { kind: 'done', added: 2, existing: 1, failed: 1 });
  assert.deepEqual(skillsImportNotice({ added: 0, existing: 0, failed: [], error: 'skills_full', live: 58, wanted: 3 }), { kind: 'full', live: 58, wanted: 3 });
  assert.deepEqual(skillsImportNotice({ added: 0, existing: 0, failed: [], error: 'too_many' }), { kind: 'error', code: 'too_many' });
  assert.equal(skillsImportNotice({ added: 0, existing: 0, failed: [] }), null, 'no SKILL.md in the repo: nothing said');
  assert.equal(skillsImportNotice(undefined), null);
});
