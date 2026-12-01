import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanGroups, cleanOrder, dissolveGroup, iconGroup, newGroup, outOfGroup, putInGroup, renameGroup, type SpaceGroup } from '../../protocol/spacegroups.ts';
import { barLayout, groupBadges, groupId, groupUnfolded, moveEntry, orderAfter, type Lay } from '../src/mygroups.ts';

const sp = (id: string, name = id.toUpperCase()) => ({ id, name });
const SPACES = [sp('zen', 'Zen'), sp('acme', 'Acme'), sp('ops', 'Ops'), sp('bar', 'Bar')];

test('groups: a new group takes the space out of its old one, an emptied group is gone', () => {
  let g: SpaceGroup[] = newGroup([], 'g1', '  Clients   du  Sud ', 'acme');
  assert.deepEqual(g, [{ id: 'g1', name: 'Clients du Sud', spaces: ['acme'] }]);
  g = putInGroup(g, 'zen', 'g1');
  g = newGroup(g, 'g2', 'Perso', 'acme');
  assert.deepEqual(g, [{ id: 'g1', name: 'Clients du Sud', spaces: ['zen'] }, { id: 'g2', name: 'Perso', spaces: ['acme'] }], 'one space in one group only');
  g = putInGroup(g, 'zen', 'g2');
  assert.deepEqual(g, [{ id: 'g2', name: 'Perso', spaces: ['acme', 'zen'] }], 'g1 emptied: gone');
  assert.deepEqual(newGroup(g, 'g3', '   ', 'ops'), g, 'no name: nothing created');
  assert.deepEqual(putInGroup(g, 'ops', 'nope'), g, 'unknown group: unchanged');
  g = outOfGroup(g, 'acme');
  assert.deepEqual(g, [{ id: 'g2', name: 'Perso', spaces: ['zen'] }]);
  assert.deepEqual(outOfGroup(g, 'zen'), [], 'last space out: the group is gone');
});

test('groups: rename, icon from the list only, dissolve puts the spaces back at the top level', () => {
  const g = [{ id: 'g1', name: 'A', spaces: ['acme', 'zen'] }];
  assert.equal(renameGroup(g, 'g1', ' B ')[0].name, 'B');
  assert.equal(renameGroup(g, 'g1', '')[0].name, 'A', 'an empty name keeps the old one');
  assert.equal(iconGroup(g, 'g1', 'rocket')[0].icon, 'rocket');
  assert.equal('icon' in iconGroup(iconGroup(g, 'g1', 'rocket'), 'g1', '')[0], false, "'' = back to the default");
  assert.equal('icon' in iconGroup(g, 'g1', 'data:image/png;base64,AA')[0], false, 'never an image');
  assert.deepEqual(dissolveGroup(g, 'g1'), []);
  assert.deepEqual(top({ groups: dissolveGroup(g, 'g1'), order: [] }), ['s:acme', 's:bar', 's:ops', 's:zen']);
});

test('groups: what the hub accepts (cleanGroups) and repairs', () => {
  assert.deepEqual(cleanGroups([{ id: 'a', name: 'A', spaces: ['zen'] }, { id: 'b', name: 'B', spaces: ['zen', 'ops', 'ops'] }, { id: 'c', name: 'C', spaces: [] }]),
    [{ id: 'a', name: 'A', spaces: ['zen'] }, { id: 'b', name: 'B', spaces: ['ops'] }]);
  assert.equal(cleanGroups({}), null);
  assert.equal(cleanGroups([{ id: 'a', name: 'A', icon: 'nope', spaces: ['zen'] }]), null);
  assert.equal(cleanGroups([{ id: 'a', name: 'A', spaces: ['zen'], icon: 'folder' }])![0].icon, undefined, 'the folder is the default, not stored');
  assert.match(groupId(n => new Uint8Array(n).fill(250)), /^[a-z0-9]{10}$/);
});

test('order: what the hub accepts (cleanOrder) and repairs', () => {
  const gs = [{ id: 'g1', name: 'A', spaces: ['zen'] }];
  assert.deepEqual(cleanOrder(['g:g1', 's:ops', 's:ops', 's:zen', 'g:gone', 's:acme'], gs), ['g:g1', 's:ops', 's:acme'],
    'twice = once, a grouped space and a group gone leave it');
  assert.deepEqual(cleanOrder([], gs), []);
  for (const bad of ['x', ['ops'], ['s:../etc'], ['g:BAD'], ['x:ops'], [1], Array.from({ length: 231 }, (_, i) => `s:s${i}`)])
    assert.equal(cleanOrder(bad, gs), null, JSON.stringify(bad).slice(0, 40));
  assert.deepEqual(cleanOrder(['g:zen', 's:zen'], [{ id: 'zen', name: 'Z', spaces: ['ops'] }]), ['g:zen', 's:zen'], 'a group id equal to a space id: two entries');
});

// The top level as keys, a group with its spaces: « g:g1(zen,ops) »; muted block after « | ».
const top = (lay: Lay, muted = new Set<string>()) => {
  const b = barLayout(lay, SPACES, muted);
  return [...b.top.map(e => 'group' in e ? `${e.key}(${e.spaces.map(s => s.id)})` : e.key), ...(b.muted.length ? ['|', ...b.muted.map(s => s.id)] : [])];
};

test('bar: one mixed list in my order, the unplaced after by name, groups and spaces mixed; muted spaces at the bottom', () => {
  const groups = [{ id: 'g2', name: 'perso', spaces: ['zen', 'left'] }, { id: 'g1', name: 'Clients', spaces: ['ops', 'acme'] }, { id: 'g3', name: 'Gone', spaces: ['left'] }];
  assert.deepEqual(top({ groups, order: [] }, new Set(['acme'])), ['s:bar', 'g:g1(ops,acme)', 'g:g2(zen)'],
    'nothing placed: by name (Bar, Clients, perso); a muted space stays in its group, last; a group holding none of my spaces is not drawn');
  assert.deepEqual(top({ groups, order: ['g:g2', 's:left', 's:bar'] }), ['g:g2(zen)', 's:bar', 'g:g1(ops,acme)'], 'my order first, then by name');
  assert.deepEqual(top({ groups: [], order: ['s:ops', 's:zen'] }, new Set(['ops'])), ['s:zen', 's:acme', 's:bar', '|', 'ops'], 'a muted space leaves its place for the bottom');
  assert.deepEqual(barLayout({ groups: [], order: ['s:left', 's:zen'] }, SPACES, new Set()).keys, ['s:left', 's:zen', 's:acme', 's:bar', 's:ops'],
    'keys: the stored order (a space I left keeps its place), then the unplaced');
  assert.deepEqual(top({ groups: [{ id: 'g1', name: 'A', spaces: ['zen', 'acme', 'ops'] }], order: [] }), ['g:g1(zen,acme,ops)', 's:bar'], 'inside a group: its own order, not by name');
});

test('move: reorder the top level, into a group, out of it, inside it; a group never into a group', () => {
  const lay: Lay = { groups: [{ id: 'g1', name: 'Clients', spaces: ['ops', 'acme'] }], order: [] };
  const keys = () => barLayout(cur, SPACES, new Set()).keys;
  let cur = lay;
  const mv = (key: string, into: string | null, ref: string | null, after = false) => { cur = moveEntry(cur, keys(), key, { into, ref, after }); return top(cur); };
  assert.deepEqual(top(cur), ['s:bar', 'g:g1(ops,acme)', 's:zen']);
  assert.deepEqual(mv('s:zen', null, 's:bar'), ['s:zen', 's:bar', 'g:g1(ops,acme)'], 'before the first');
  assert.deepEqual(cur.order, ['s:zen', 's:bar', 'g:g1'], 'the order names everything on screen once moved');
  assert.deepEqual(mv('g:g1', null, 's:zen'), ['g:g1(ops,acme)', 's:zen', 's:bar'], 'a group moves like a space');
  assert.deepEqual(mv('s:bar', 'g1', null), ['g:g1(ops,acme,bar)', 's:zen'], 'dropped on a group: inside, at its end');
  assert.deepEqual(mv('s:bar', 'g1', 's:ops'), ['g:g1(bar,ops,acme)', 's:zen'], 'inside a group, before a space');
  assert.deepEqual(mv('s:ops', 'g1', 's:acme', true), ['g:g1(bar,acme,ops)', 's:zen'], 'inside a group, after a space');
  assert.deepEqual(mv('s:acme', null, 's:zen', true), ['g:g1(bar,ops)', 's:zen', 's:acme'], 'out of the group, after a space');
  assert.deepEqual(mv('s:ops', null, null), ['g:g1(bar)', 's:zen', 's:acme', 's:ops'], 'at the end');
  assert.deepEqual(mv('g:g1', 'g1', null), ['g:g1(bar)', 's:zen', 's:acme', 's:ops'], 'a group into a group: unchanged');
  assert.deepEqual(mv('s:bar', null, 'g:g1', true), ['s:bar', 's:zen', 's:acme', 's:ops'], 'last space out: the group is gone, the space where it was');
  assert.deepEqual(cur.groups, []);
  assert.deepEqual(moveEntry(cur, keys(), 's:zen', { into: 'nope', ref: null, after: false }), cur, 'unknown group: unchanged');
  assert.deepEqual(moveEntry(cur, keys(), 's:zen', { into: null, ref: 's:zen', after: false }), cur, 'onto itself: unchanged');
});

test('order after a menu edit: a new group takes the place of its space, out of a group = right after it, dissolve in place', () => {
  const start: Lay = { groups: [{ id: 'g1', name: 'Clients', spaces: ['ops', 'acme'] }], order: ['s:zen', 'g:g1', 's:bar'] };
  assert.deepEqual(orderAfter(start, newGroup(start.groups, 'g2', 'Perso', 'zen')), ['g:g2', 'g:g1', 's:bar']);
  assert.deepEqual(orderAfter(start, outOfGroup(start.groups, 'acme')), ['s:zen', 'g:g1', 's:acme', 's:bar']);
  assert.deepEqual(orderAfter(start, dissolveGroup(start.groups, 'g1')), ['s:zen', 's:ops', 's:acme', 's:bar']);
  assert.deepEqual(orderAfter(start, putInGroup(start.groups, 'bar', 'g1')), ['s:zen', 'g:g1'], 'a space put in a group leaves the order');
  assert.deepEqual(orderAfter({ groups: start.groups, order: [] }, outOfGroup(start.groups, 'acme')), [], 'nothing placed: stays unplaced (by name)');
});

test('bar: a folded group counts its spaces, muted ones never; unfolded while it holds the open space', () => {
  const counts = (id: string) => ({ zen: { you: 2, calm: 1 }, acme: { you: 5, calm: 3 }, ops: { you: 0, calm: 4 } } as Record<string, { you: number; calm: number }>)[id] ?? { you: 0, calm: 0 };
  assert.deepEqual(groupBadges(SPACES, new Set(['acme']), counts), { you: 2, calm: 5 });
  const x = { group: { id: 'g1', name: 'A', spaces: ['zen'] }, spaces: [sp('zen')] };
  assert.equal(groupUnfolded(new Set(), x, null), false, 'folded by default');
  assert.equal(groupUnfolded(new Set(), x, 'zen'), true);
  assert.equal(groupUnfolded(new Set(['g1']), x, 'ops'), true);
});
