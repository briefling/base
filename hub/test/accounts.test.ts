// Accounts of the public platform, step 1 (hub/src/accounts.ts): profile, owner of a space, quotas, the backfill plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentsToOwn, canCreateSpace, planBackfill, quotaIn, setOwner, setValidated, spacesLeft, QUOTA_SPACES_MAX } from '../src/accounts.ts';
import { adminsOf, isSpaceAdmin, type Deps, type Space } from '../src/router.ts';
import { memStore } from './memstore.ts';

const deps = () => { const ms = memStore(); return { ms, deps: { store: ms.store, now: () => 1, newId: () => 'x', sender: {} } as unknown as Deps } };
const sp = (id: string, members: string[], extra: Partial<Space> = {}): Space => ({ id, members, trusted: members.slice(0, 1), defaultAgent: 'gaston', version: 1, ...extra });

test('quotaIn: a whole number of spaces from 0 to the max, nothing = unlimited, the rest refused', () => {
  assert.deepEqual(quotaIn(undefined), {}); assert.deepEqual(quotaIn(null), {}); assert.deepEqual(quotaIn({}), {});
  assert.deepEqual(quotaIn({ spaces: 0 }), { spaces: 0 }); assert.deepEqual(quotaIn({ spaces: 3 }), { spaces: 3 });
  assert.deepEqual(quotaIn({ spaces: QUOTA_SPACES_MAX }), { spaces: QUOTA_SPACES_MAX });
  for (const bad of [{ spaces: -1 }, { spaces: 1.5 }, { spaces: '3' }, { spaces: QUOTA_SPACES_MAX + 1 }, { agents: 2 }, [3], 3, 'x'])
    assert.equal(quotaIn(bad), null, JSON.stringify(bad));
});

test('spacesLeft / canCreateSpace: validated only, unlimited without quota, the owned ones counted', () => {
  assert.equal(spacesLeft(null), 0); assert.equal(canCreateSpace(null), false, 'no profile = not validated');
  assert.equal(canCreateSpace({ validated: false, owned: 0 }), false);
  assert.equal(spacesLeft({ validated: true, owned: 40 }), Infinity);
  assert.equal(spacesLeft({ validated: true, quota: { spaces: 2 }, owned: 1 }), 1);
  assert.equal(canCreateSpace({ validated: true, quota: { spaces: 2 }, owned: 2 }), false);
  assert.equal(spacesLeft({ validated: true, quota: { spaces: 1 }, owned: 3 }), 0, 'over a lowered quota: 0, never negative');
});

test('setValidated: keeps the quota unless one is given, never touches the count', async () => {
  const { deps: d, ms } = deps();
  ms.spaces.s1 = sp('s1', ['ann']);
  await setValidated(d, 'ann', false, { spaces: 1 });
  assert.equal(await setOwner(d, 's1', 'ann'), 'ok');
  await setValidated(d, 'ann', true);
  assert.deepEqual(await d.store.getProfile('ann'), { validated: true, quota: { spaces: 1 }, owned: 1 });
  await setValidated(d, 'ann', true, {});
  assert.deepEqual(await d.store.getProfile('ann'), { validated: true, owned: 1 }, 'empty quota = unlimited');
});

test('setOwner: a member only, moves the count, refused past the quota', async () => {
  const { deps: d, ms } = deps();
  ms.spaces.s1 = sp('s1', ['ann', 'bob']); ms.spaces.s2 = sp('s2', ['ann', 'bob']);
  assert.equal(await setOwner(d, 'nope', 'ann'), 'missing');
  assert.equal(await setOwner(d, 's1', 'eve'), 'not_member', 'never an owner outside the members');
  assert.equal(ms.spaces.s1.owner, undefined);
  assert.equal(await setOwner(d, 's1', 'ann'), 'ok');
  assert.equal(await setOwner(d, 's1', 'ann'), 'ok', 'already the owner');
  assert.equal((await d.store.getProfile('ann'))!.owned, 1);
  await setValidated(d, 'bob', true, { spaces: 1 });
  assert.equal(await setOwner(d, 's1', 'bob'), 'ok', 'moved from ann');
  assert.equal((await d.store.getProfile('ann'))!.owned, 0);
  assert.equal(await setOwner(d, 's2', 'bob'), 'quota');
  assert.equal(ms.spaces.s2.owner, undefined);
});

test('adminsOf: the owner is an admin while a member, listed once', () => {
  assert.deepEqual(adminsOf(sp('s', ['ann', 'bob'], { owner: 'bob' })), ['bob']);
  assert.deepEqual(adminsOf(sp('s', ['ann', 'bob'], { owner: 'bob', admins: ['bob', 'ann'] })), ['bob', 'ann']);
  assert.deepEqual(adminsOf(sp('s', ['ann'], { owner: 'bob', admins: ['ann'] })), ['ann'], 'an owner who is not a member is no admin');
  assert.equal(isSpaceAdmin(sp('s', ['ann', 'bob'], { owner: 'bob' }), 'bob'), true);
  assert.equal(isSpaceAdmin(sp('s', ['ann', 'bob'], { owner: 'bob', archived: { by: 'ann', at: 1 } } as any), 'bob'), false, 'archived: no admin');
});

test('planBackfill: unowned spaces to the owner when a member, the others listed, every account validated once', () => {
  const spaces = [sp('a', ['ada', 'kim']), sp('b', ['kim']), sp('c', ['ada'], { owner: 'kim' }), sp('d', ['ada', 'lou'], { archived: { by: 'ada', at: 1 } } as any)];
  const p = planBackfill(spaces, 'ada', new Map([['kim', { validated: true, owned: 1 }], ['lou', { validated: false, owned: 0 }]]));
  assert.deepEqual(p.owners, ['a', 'd'], 'archived spaces too: they stay owned');
  assert.deepEqual(p.notMember, ['b'], 'never joined for it');
  assert.deepEqual(p.validate, ['ada', 'lou']);
  assert.deepEqual(p.people, ['ada', 'kim', 'lou']);
  const again = planBackfill(spaces.map(s => p.owners.includes(s.id) ? { ...s, owner: 'ada' } : s), 'ada',
    new Map(p.people.map(u => [u, { validated: true, owned: 0 }])));
  assert.deepEqual([again.owners, again.validate], [[], []], 'idempotent');
});

test('agentsToOwn: the served agents with no owner on record, once each, sorted', () => {
  const owners = new Map<string, string | null>([['gaston', null], ['nova', 'joachim']]);
  assert.deepEqual(agentsToOwn(['nova', 'gaston', 'zed', 'gaston'], owners), ['gaston', 'zed']);
  assert.deepEqual(agentsToOwn([], owners), []);
});
