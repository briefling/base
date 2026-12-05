import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { forceBlock, countedHolders } from '../../protocol/force.ts';

const BLAIR = { kind: 'human' as const, id: 'blair' };   // lead
const JOACHIM = { kind: 'human' as const, id: 'joachim' }; // member, not a lead
const MINI = { kind: 'instance' as const, id: 'mini' };

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'joachim'], trusted: ['blair'], admins: ['blair'], defaultAgent: 'gaston', agents: ['gaston'],
    names: { blair: 'Blair', joachim: 'Joachim' }, version: 1 } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston'] } as any;
  let n = 0, t = 1000;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, now: () => ++t, newId: () => `id${String(++n).padStart(4, '0')}`,
    sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true }, close: async () => {} } } as unknown as Deps;
  const send = (conn: string, who: any, frame: object) => handle(deps, conn, who, JSON.stringify({ v: 2, ...frame }));
  const to = (conn: string) => sent.filter(s => s.to === conn).map(s => s.f);
  const lock = () => ms.locks['civic|gaston'];
  const post = async (text: string) => { sent.length = 0; await send('c-blair', BLAIR, { type: 'post', client_id: `k${text}`.slice(0, 60), space: 'civic', text }); return to('c-blair').find(f => f.type === 'ack').thread as string };
  const start = async (thread: string, at: number) => send('c-mini', MINI, { type: 'turn.started', thread, at });
  const done = async (thread: string, at: number) => {
    await send('c-mini', MINI, { type: 'turn.started', thread, at });
    await send('c-mini', MINI, { type: 'thread.outcome', client_id: `o${at}`, thread, outcome: 'done' });
    await send('c-mini', MINI, { type: 'turn.ended', thread, at: at + 1 });
  };
  const force = async (who: any, conn: string, thread: string) => { sent.length = 0; await send(conn, who, { type: 'force.start', client_id: 'f1', thread }); return to(conn).find(f => f.client_id === 'f1' || f.ref === 'f1') };
  return { ms, deps, send, sent, to, lock, post, start, done, force };
}
async function connected(w: ReturnType<typeof world>) {
  await w.send('c-blair', BLAIR, { type: 'subscribe', spaces: ['civic'] });
  await w.send('c-joachim', JOACHIM, { type: 'subscribe', spaces: ['civic'] });
  await w.send('c-mini', MINI, { type: 'subscribe', spaces: ['civic'] });
  w.sent.length = 0;
}

test('forceBlock: dependencies first, then « not queued »; countedHolders leaves forced places out', () => {
  const base = { queued: true, after: false, planOpen: null, board: false, parked: false };
  assert.equal(forceBlock(base), null);
  assert.equal(forceBlock({ ...base, queued: false, after: true }), 'after');
  assert.equal(forceBlock({ ...base, planOpen: false }), 'plan');
  assert.equal(forceBlock({ ...base, planOpen: true }), null);
  assert.equal(forceBlock({ ...base, board: true }), 'board');
  assert.equal(forceBlock({ ...base, parked: true }), 'parked');
  assert.equal(forceBlock({ ...base, queued: false }), 'not_queued');
  assert.equal(countedHolders({ holders: ['a', 'b'], forced: ['b'] }), 1);
  assert.equal(countedHolders({ holders: ['a'] }), 1);
});

test('force: a lead starts a queued thread at once on one place more; its end gives that place back to nobody', async () => {
  const w = world(); await connected(w);
  const a = await w.post('Deploy'); await w.start(a, 10);
  const b = await w.post('Fix the CSS');
  const c = await w.post('Docs');
  assert.deepEqual([w.lock().holders, w.lock().queue], [[a], [b, c]]);
  // a member who is not a lead: refused, nothing moves
  assert.equal((await w.force(JOACHIM, 'c-joachim', b))?.code, 'forbidden');
  assert.deepEqual(w.lock().queue, [b, c]);
  // the lead: B starts now, delivered as a normal turn (not a talk turn)
  const r = await w.force(BLAIR, 'c-blair', b);
  assert.deepEqual(r, { v: 2, type: 'force.started', client_id: 'f1', thread: b });
  assert.deepEqual([w.lock().holders, w.lock().queue, w.lock().forced], [[a, b], [c], [b]]);
  const d = w.to('c-mini').filter(f => f.type === 'deliver' && f.thread === b);
  assert.equal(d.length, 1); assert.equal(d[0].context.queued, undefined, 'a work turn, not a talk turn');
  const ev = w.to('c-joachim').filter(f => f.event === 'lock.updated').at(-1);
  assert.deepEqual(ev.data.forced, [b], 'the tabs see the forced place');
  // B (forced) finishes first: its place goes away, C still waits behind A
  await w.done(b, 20);
  assert.deepEqual([w.lock().holders, w.lock().queue, w.lock().forced], [[a], [c], []]);
  // A finishes: C gets the normal place
  await w.done(a, 30);
  assert.deepEqual(w.lock().holders, [c]);
});

test('force: the forced thread counts beyond the limit; A ends first and C takes A\'s place, not B\'s', async () => {
  const w = world(); await connected(w);
  const a = await w.post('A'); await w.start(a, 10);
  const b = await w.post('B'); const c = await w.post('C'); const d = await w.post('D');
  await w.force(BLAIR, 'c-blair', b);
  await w.done(a, 20);
  assert.deepEqual([w.lock().holders, w.lock().queue, w.lock().forced], [[b, c], [d], [b]], 'one counted place: C');
  // Release of the forced thread gives no place to D
  w.sent.length = 0;
  await w.send('c-blair', BLAIR, { type: 'action', thread: b, kind: 'release' });
  assert.deepEqual([w.lock().holders, w.lock().queue, w.lock().forced], [[c], [d], []]);
});

test('force: refused for a thread not queued, one waiting on another thread, a plan step not opened, a parked one', async () => {
  const w = world(); await connected(w);
  const a = await w.post('A'); await w.start(a, 10);
  assert.equal((await w.force(BLAIR, 'c-blair', a))?.code, 'not_queued', 'holder');
  const b = await w.post('B');
  // waits on another thread (propose_thread `after`)
  w.ms.threads[b].after = [{ id: a, title: 'A', state: 'wait' }];
  assert.equal((await w.force(BLAIR, 'c-blair', b))?.code, 'after');
  delete w.ms.threads[b].after;
  // plan step whose plan is not on it
  w.ms.threads[b].plan = { parent: 'p', card: 'card1', step: 1, of: 3 };
  w.ms.msgs.push({ id: 'card1', thread: 'p', author: { kind: 'agent', id: 'gaston' }, type: 'plan', text: '', at: 1, plan: { by: 'gaston', status: 'running', current: 0, steps: [] } } as any);
  assert.equal((await w.force(BLAIR, 'c-blair', b))?.code, 'plan');
  delete w.ms.threads[b].plan;
  // parked behind an action
  w.ms.threads[b].facts.parked = 'stack:prod';
  assert.equal((await w.force(BLAIR, 'c-blair', b))?.code, 'parked');
  w.ms.threads[b].facts.parked = null;
  w.ms.resources['civic|stack:prod'] = { space: 'civic', resource: 'stack:prod', holders: ['x'], agents: ['gaston'], queue: [b], by: {}, since: 1, version: 1 } as any;
  assert.equal((await w.force(BLAIR, 'c-blair', b))?.code, 'parked');
  delete w.ms.resources['civic|stack:prod'];
  // board-driven space
  Object.assign(w.ms.spaces.civic, { driver: 'board', github: { owner: 'o', project: 1, repos: [] }, modules: undefined });
  const boardCode = (await w.force(BLAIR, 'c-blair', b))?.code;
  delete (w.ms.spaces.civic as any).driver; delete (w.ms.spaces.civic as any).github;
  assert.equal(boardCode, 'board', 'the board\'s order (blocked_by) rules');
  assert.deepEqual(w.lock().queue, [b], 'never moved');
  assert.equal(w.lock().forced, undefined);
  // and then it works
  assert.equal((await w.force(BLAIR, 'c-blair', b))?.type, 'force.started');
});
