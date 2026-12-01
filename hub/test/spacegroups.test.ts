import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';

const BLAIR = { kind: 'human' as const, id: 'blair' };
const SAM = { kind: 'human' as const, id: 'sam' };

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], admins: ['blair'], defaultAgent: 'gaston', agents: ['gaston'], names: {}, version: 1 } as any;
  ms.spaces.solo = { id: 'solo', name: 'Solo', members: ['blair'], trusted: ['blair'], admins: ['blair'], defaultAgent: 'gaston', agents: ['gaston'], names: {}, version: 1 } as any;
  let t = 1000;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, now: () => ++t, newId: () => `id${++t}`,
    sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true }, close: async () => {} } } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return [...sent]; };
  return { ms, deps, send, sent };
}
const sub = async (w: ReturnType<typeof world>, space: string, connId: string, principal: string) => {
  await w.ms.store.putSub(space, { connId, kind: 'human', principal });
};
const G = (name: string, spaces: string[], icon?: string) => ({ id: name.toLowerCase().replace(/[^a-z0-9]/g, ''), name, ...(icon ? { icon } : {}), spaces });

test('space groups: my groups go to my connections only, never to another member of the same spaces', async () => {
  const w = world();
  // Blair: a laptop subscribed to both spaces, a phone to both; Sam: one tab on civic.
  for (const s of ['civic', 'solo']) { await sub(w, s, 'c-blair-mac', 'blair'); await sub(w, s, 'c-blair-phone', 'blair'); }
  await sub(w, 'civic', 'c-sam', 'sam');
  const out = await w.send(BLAIR, 'c-blair-mac', { type: 'spacegroups.set', groups: [G('Clients', ['civic', 'solo'], 'rocket')], at: 50 });
  const to = out.filter(x => x.f.event === 'spacegroups.updated').map(x => x.to).sort();
  assert.deepEqual(to, ['c-blair-mac', 'c-blair-phone'], 'each of my devices once, Sam never');
  assert.deepEqual(out[0].f.data, { groups: [{ id: 'clients', name: 'Clients', icon: 'rocket', spaces: ['civic', 'solo'] }], order: [], at: 50 });
  // Sam reads theirs: none, never Blair's.
  const [samGet] = await w.send(SAM, 'c-sam', { type: 'spacegroups.get', client_id: 'g1' });
  assert.deepEqual(samGet.f, { v: 2, type: 'spacegroups', client_id: 'g1', groups: [], order: [], at: 0 });
  const [blairGet] = await w.send(BLAIR, 'c-blair-phone', { type: 'spacegroups.get', client_id: 'g2' });
  assert.equal(blairGet.to, 'c-blair-phone');
  assert.deepEqual(blairGet.f.groups.map((g: any) => g.name), ['Clients']);
  // Sam's own groups leave Blair's untouched.
  await w.send(SAM, 'c-sam', { type: 'spacegroups.set', groups: [G('Mine', ['civic'])], at: 60 });
  assert.deepEqual((await w.ms.store.getSpaceGroups('blair'))!.groups.map(g => g.name), ['Clients']);
  assert.deepEqual((await w.ms.store.getSpaceGroups('sam'))!.groups.map(g => g.name), ['Mine']);
});

test('space groups: an older list is dropped, one space in one group, an empty group is gone', async () => {
  const w = world();
  await sub(w, 'civic', 'c1', 'blair');
  await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [G('A', ['civic'])], at: 100 });
  const late = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [], at: 99 });
  assert.equal(late.length, 0, 'older edit: nothing written, nothing sent');
  assert.deepEqual((await w.ms.store.getSpaceGroups('blair'))!.at, 100);
  const out = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [G('A', ['civic', 'civic']), G('B', ['civic', 'solo']), G('Empty', [])], at: 101 });
  assert.deepEqual(out[0].f.data.groups, [{ id: 'a', name: 'A', spaces: ['civic'] }, { id: 'b', name: 'B', spaces: ['solo'] }]);
});

test('space groups: the top-level order is checked (cleanOrder), repaired, and kept when an older client sends none', async () => {
  const w = world();
  await sub(w, 'civic', 'c1', 'blair');
  const out = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [G('A', ['solo'])], order: ['s:civic', 'g:a', 's:solo', 'g:gone', 's:civic'], at: 10 });
  assert.deepEqual(out[0].f.data.order, ['s:civic', 'g:a'], 'a grouped space, a group gone and a duplicate leave it');
  const [got] = await w.send(BLAIR, 'c1', { type: 'spacegroups.get', client_id: 'x' });
  assert.deepEqual(got.f.order, ['s:civic', 'g:a']);
  // A client from before the order (no `order`): the stored one stays, cleaned against the new groups.
  const old = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [G('B', ['civic'])], at: 11 });
  assert.deepEqual(old[0].f.data, { groups: [{ id: 'b', name: 'B', spaces: ['civic'] }], order: [], at: 11 }, 'civic now grouped, a gone: both leave the order');
  await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [], order: ['s:solo', 's:civic'], at: 12 });
  const kept = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [G('B', ['civic'])], at: 13 });
  assert.deepEqual(kept[0].f.data.order, ['s:solo']);
  for (const order of ['x', ['civic'], ['s:../x'], ['g:BAD'], Array.from({ length: 231 }, (_, i) => `s:s${i}`)]) {
    const [e] = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [], order, at: 20 });
    assert.equal(e.f.code, 'bad_groups', JSON.stringify(order).slice(0, 40));
  }
  assert.equal((await w.ms.store.getSpaceGroups('blair'))!.at, 13, 'a refused order writes nothing');
});

test('space groups: a malformed list is refused bad_groups and changes nothing', async () => {
  const w = world();
  await sub(w, 'civic', 'c1', 'blair');
  for (const groups of [
    'x', [{ id: 'BAD ID', name: 'A', spaces: ['civic'] }], [G('A', ['civic']), G('A', ['solo'])], [{ id: 'a', name: '   ', spaces: ['civic'] }],
    [{ id: 'a', name: 'x'.repeat(41), spaces: ['civic'] }], [{ id: 'a', name: 'A', icon: 'data:image/png;base64,AAAA', spaces: ['civic'] }],
    [{ id: 'a', name: 'A', spaces: ['../etc'] }], Array.from({ length: 31 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, spaces: [`s${i}`] })),
  ]) {
    const [e] = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups, at: 10 });
    assert.equal(e.f.type, 'error', JSON.stringify(groups).slice(0, 80));
    assert.equal(e.f.code, 'bad_groups');
  }
  const [e] = await w.send(BLAIR, 'c1', { type: 'spacegroups.set', groups: [], at: 0 });
  assert.equal(e.f.code, 'bad_frame');
  assert.equal(await w.ms.store.getSpaceGroups('blair'), null);
});
