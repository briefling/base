// Skills of a space (protocol/skills.ts): what an agent's proposal may hold and the index carried by every turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKILL_INDEX_CHARS, SKILL_INDEX_MAX, SKILL_TEXT_MAX, cleanSkillText, publishedSkill, skillIndex, skillNeedsTrust, skillProposalIn, type SpaceSkill } from '../../protocol/skills.ts';

const sk = (name: string, x: Partial<SpaceSkill> = {}): SpaceSkill => ({ id: name, space: 's', name, description: 'd', text: 't', sources: ['x'], author: 'a', thread: 't', by: 'b', at: 1, status: 'published', version: 1, ...x });

test('skills: a proposal is cleaned (bidi and control characters out, one-line description) or refused', () => {
  const p = skillProposalIn({ name: 'deploy-prod', description: ' Deploy\n the\u202e prod ', text: 'a\u202eb\r\nc\t\u0000d\n\n\n\ne  ', tags: ['deploy'] });
  assert.deepEqual(p, { name: 'deploy-prod', description: 'Deploy the prod', text: 'ab\nc\td\n\ne', tags: ['deploy'], sources: ['this thread'] });
  for (const bad of [{ name: '-x' }, { name: 'a_b' }, { description: '\u0000' }, { text: ' \n ' }, { text: 'x'.repeat(SKILL_TEXT_MAX + 1) }, { tags: 'deploy' }, { sources: [''] }])
    assert.equal(skillProposalIn({ name: 'ok', description: 'd', text: 't', ...bad }), null, JSON.stringify(bad).slice(0, 40));
  assert.equal(cleanSkillText('x'.repeat(SKILL_TEXT_MAX)), 'x'.repeat(SKILL_TEXT_MAX));
});

test('skills: the index lists published skills by name within its line and char caps', () => {
  const all = [sk('b'), sk('a'), sk('c', { status: 'pending' }), sk('d', { status: 'archived' })];
  assert.deepEqual(skillIndex(all), { index: [{ name: 'a', description: 'd' }, { name: 'b', description: 'd' }], more: 0 });
  const many = Array.from({ length: 50 }, (_, i) => sk(`s${String(i).padStart(2, '0')}`));
  assert.deepEqual([skillIndex(many).index.length, skillIndex(many).more], [SKILL_INDEX_MAX, 10]);
  const long = Array.from({ length: 30 }, (_, i) => sk(`l${String(i).padStart(2, '0')}`, { description: 'x'.repeat(157) }));
  const r = skillIndex(long);
  assert.ok(r.index.reduce((n, s) => n + s.name.length + s.description.length, 0) <= SKILL_INDEX_CHARS);
  assert.deepEqual([r.index.length, r.more], [25, 5]);
});

test('skills: one published version per name; archive, restore and updates need a trusted human', () => {
  assert.equal(publishedSkill([sk('a', { status: 'archived' }), sk('a', { id: 'a2' })], 'a')?.id, 'a2');
  assert.deepEqual([skillNeedsTrust('approve', {}), skillNeedsTrust('approve', { replaces: 'x' }), skillNeedsTrust('reject', { replaces: 'x' }), skillNeedsTrust('restore', {}), skillNeedsTrust('archive', {})],
    [false, true, false, true, true]);
});
