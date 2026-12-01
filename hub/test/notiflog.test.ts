// History of the notifications (protocol/notiflog.ts, hub/src/notiflog.ts): the Push Lambda keeps one row per
// recipient of what it computes (device or not, mutes applied), 7-day TTL; `notif.list` reads them back for their
// person only, titles read now and each one re-checked; `notif.seen` / `notif.read` are personal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { sendPushes, type StoredPush } from '../src/push.ts';
import { NOTIF_MAX, NOTIF_TTL_MS, notifTarget, notifUnseen } from '../../protocol/notiflog.ts';

const BLAIR = { kind: 'human' as const, id: 'blair' };
const SAM = { kind: 'human' as const, id: 'sam' };
const DAY = 86_400_000;

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair'], admins: ['blair'], defaultAgent: 'gaston', agents: ['gaston'], names: { sam: 'Sam', blair: 'Blair' }, version: 1 } as any;
  let t = 1_800_000_000_000;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, now: () => t, newId: () => `id${++t}`,
    sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true }, close: async () => {} } } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return [...sent]; };
  const list = async (who: any) => (await send(who, `c-${who.id}`, { type: 'notif.list', client_id: 'l1' })).find(x => x.f.type === 'notif.list')!.f;
  const thread = (id: string, x: Record<string, unknown> = {}) => {
    ms.threads[id] = { id, space: 'civic', kind: 'thread', title: `Title ${id}`, owner: 'gaston', author: 'blair', state: 'you', people: ['blair', 'sam'], updatedAt: t - 5, version: 3, lastTurnAt: 0, facts: {}, ...x };
  };
  const calls: string[] = [];
  const push = (job: any) => sendPushes({ store: ms.store, now: () => t, send: async (s: StoredPush) => { calls.push(s.endpoint); return 201 } }, job);
  return { ms, deps, send, list, thread, push, calls, at: (x: number) => { t = x }, now: () => t };
}

test('notif log: every recipient of a push gets a row, device or not, kept 7 days (TTL), listed newest first with its title', async () => {
  const w = world();
  // Blair has a device, Sam none: both are logged, one push goes out.
  await w.ms.store.putPush('blair', { id: 'd1', endpoint: 'https://fcm.googleapis.com/fcm/send/b1', keys: { p256dh: 'p', auth: 'a' }, lang: 'fr', at: 1 });
  w.thread('t1');
  assert.equal((await w.push({ thread: 't1', version: 3 })).sent, 1);
  assert.deepEqual(w.calls, ['https://fcm.googleapis.com/fcm/send/b1']);
  for (const u of ['blair', 'sam']) {
    const rows = Object.values(w.ms.notifs[u]);
    assert.equal(rows.length, 1, u);
    assert.deepEqual({ kind: rows[0].kind, thread: rows[0].thread, space: rows[0].space, upd: rows[0].upd }, { kind: 'turn', thread: 't1', space: 'civic', upd: w.ms.threads.t1.updatedAt });
    assert.equal(rows[0].ttl, Math.floor((w.now() + NOTIF_TTL_MS) / 1000), 'expires 7 days after it rang');
    assert.equal((rows[0] as any).title, undefined, 'no content stored: the title is read at list time (sealed store)');
  }
  // A message to Sam, an approval later: newest first.
  w.at(w.now() + 1000);
  await w.push({ thread: 't1', version: 4, to: ['sam'], by: 'blair' });
  const l = await w.list(SAM);
  assert.deepEqual(l.items.map((i: any) => [i.kind, i.title, i.by ?? null, i.read]), [['msg', 'Title t1', 'blair', false], ['turn', 'Title t1', null, false]]);
  assert.equal(l.seenAt, 0);
  assert.equal(notifUnseen(l.items, l.seenAt), 2);
  assert.deepEqual(notifTarget(l.items[0]), { type: 'open', space: 'civic', thread: 't1' });
});

test('notif log: mutes follow the push (Your turn with nobody known skips who muted; a message goes to its list only)', async () => {
  const w = world();
  await w.send(SAM, 'c-sam', { type: 'mute.set', space: 'civic', on: true, at: 1 });
  w.thread('t2', { people: [] });
  await w.push({ thread: 't2', version: 3 });
  assert.deepEqual(Object.keys(w.ms.notifs), ['blair'], 'Sam muted the space: not logged either');
  // The message list was computed with withoutMuted upstream (hub/src/mute.ts): the log takes it as is.
  await w.push({ thread: 't2', version: 4, to: ['blair'], by: 'sam' });
  assert.equal(w.ms.notifs.sam, undefined);
  assert.equal(Object.keys(w.ms.notifs.blair).length, 2);
  // Not a member any more: never logged (the push filters to the members).
  await w.push({ thread: 't2', version: 5, to: ['mallory'], by: 'blair' });
  assert.equal(w.ms.notifs.mallory, undefined);
});

test('notif list: read once its conversation is read since; dropped when private, left, expired; capped at NOTIF_MAX', async () => {
  const w = world();
  w.thread('t1'); w.thread('t3');
  await w.push({ thread: 't1', version: 3 });
  w.at(w.now() + 10);
  await w.push({ thread: 't3', version: 3 });
  let l = await w.list(SAM);
  assert.deepEqual(l.items.map((i: any) => [i.thread, i.read]), [['t3', false], ['t1', false]]);
  w.ms.seenM['sam|civic|t1'] = w.ms.threads.t1.updatedAt; // Sam opened t1 (read mark = its updatedAt)
  l = await w.list(SAM);
  assert.deepEqual(l.items.map((i: any) => [i.thread, i.read]), [['t3', false], ['t1', true]]);
  // t3 made private to Blair: gone from Sam's list, still in Blair's.
  w.ms.threads.t3.access = ['blair'];
  assert.deepEqual((await w.list(SAM)).items.map((i: any) => i.thread), ['t1']);
  assert.deepEqual((await w.list(BLAIR)).items.map((i: any) => i.thread), ['t3', 't1']);
  // Past 7 days (the TTL deletes late): filtered at read.
  w.at(w.now() + NOTIF_TTL_MS - 5);
  assert.deepEqual((await w.list(BLAIR)).items.map((i: any) => i.thread), ['t3'], 't1 rang 10 ms before t3: just past 7 days');
  // Sam leaves the space: nothing of it any more.
  w.ms.spaces.civic.members = ['blair'];
  assert.deepEqual((await w.list(SAM)).items, []);
  // At most NOTIF_MAX, the newest.
  w.ms.spaces.civic.members = ['blair', 'sam'];
  for (let i = 0; i < NOTIF_MAX + 5; i++) { w.at(w.now() + 1); await w.push({ thread: 't1', version: 10 + i, to: ['sam'], by: 'blair' }); }
  const big = await w.list(SAM);
  assert.equal(big.items.length, NOTIF_MAX);
  assert.ok(big.items[0].at > big.items.at(-1).at);
});

test('notif.seen / notif.read: for oneself, seen moves forward only, read one row; a bad id or someone else\'s row changes nothing', async () => {
  const w = world();
  w.thread('t1', { people: ['sam'] });
  await w.push({ thread: 't1', version: 3, to: ['sam'], by: 'blair' });
  const [item] = (await w.list(SAM)).items;
  await w.send(SAM, 'c-sam', { type: 'notif.seen', at: item.at });
  await w.send(SAM, 'c-sam', { type: 'notif.seen', at: item.at - 5 });
  let l = await w.list(SAM);
  assert.equal(l.seenAt, item.at, 'an older « seen » does not move it back');
  assert.equal(notifUnseen(l.items, l.seenAt), 0);
  assert.equal(l.items[0].read, false, 'seen is not read');
  await w.send(BLAIR, 'c-blair', { type: 'notif.read', id: item.id });
  assert.equal((await w.list(SAM)).items[0].read, false, 'Blair cannot touch Sam\'s row');
  await w.send(SAM, 'c-sam', { type: 'notif.read', id: item.id });
  assert.equal((await w.list(SAM)).items[0].read, true);
  const bad = await w.send(SAM, 'c-sam', { type: 'notif.read', id: '../PUSH#x' });
  assert.equal(bad[0]?.f.type, 'error');
  const future = await w.send(SAM, 'c-sam', { type: 'notif.seen', at: w.now() + DAY });
  assert.equal(future[0]?.f.type, 'error', 'a « seen » in the future would hide what comes next');
  const agent = await w.send({ kind: 'instance', id: 'i1' }, 'c-i', { type: 'notif.list', client_id: 'x' });
  assert.equal(agent[0]?.f.type, 'error');
});

test('notif.read ids (« Mark all read »): all of mine read at once, someone else\'s untouched, a bad or too long list refused', async () => {
  const w = world();
  w.thread('t1', { people: ['sam', 'blair'] }); w.thread('t2', { people: ['sam', 'blair'] });
  await w.push({ thread: 't1', version: 3, to: ['sam', 'blair'], by: 'gaston' });
  w.at(w.now() + 1000);
  await w.push({ thread: 't2', version: 3, to: ['sam', 'blair'], by: 'gaston' });
  const ids = (await w.list(SAM)).items.map((i: any) => i.id);
  assert.equal(ids.length, 2);
  await w.send(BLAIR, 'c-blair', { type: 'notif.read', ids });
  assert.deepEqual((await w.list(SAM)).items.map((i: any) => i.read), [false, false], 'Blair\'s frame touched only Blair\'s rows');
  await w.send(SAM, 'c-sam', { type: 'notif.read', ids });
  assert.deepEqual((await w.list(SAM)).items.map((i: any) => i.read), [true, true]);
  for (const bad of [[], [...ids, '../PUSH#x'], Array.from({ length: NOTIF_MAX + 1 }, (_, n) => `${String(1_800_000_000_000 + n).padStart(13, '0')}-abcdefabcdef`), 'x'])
    assert.equal((await w.send(SAM, 'c-sam', { type: 'notif.read', ids: bad }))[0]?.f.type, 'error', JSON.stringify(bad).slice(0, 40));
});

test('notif log: Radar, memory and reminder rows, titled at read and opening the right view', async () => {
  const w = world();
  w.ms.signals['civic|s1'] = { id: 's1', space: 'civic', title: 'CVE in openssl', severity: 'critical', state: 'new', at: 1 };
  await w.push({ signal: 's1', space: 'civic' });
  w.ms.spaces.civic.memPending = 3; w.ms.spaces.civic.trusted = ['blair', 'sam']; // reviewers: the leads (default mode)
  await w.push({ memory: 'civic' });
  w.ms.items['civic|REMINDER#r1'] = { id: 'r1', title: 'Call Ana', list: 'inbox', for: 'sam', due: { date: '2027-01-01', tz: 'UTC', at: 5 }, by: 'sam', at: 1, version: 1 };
  await w.push({ reminder: 'r1', space: 'civic', at: 5 });
  const items = (await w.list(SAM)).items;
  const by = (k: string) => items.find((i: any) => i.kind === k);
  assert.equal(by('radar')?.title, 'CVE in openssl');
  assert.deepEqual(notifTarget(by('radar')), { type: 'open', space: 'civic', view: 'radar' });
  assert.equal(by('memory')?.n, 3); assert.deepEqual(notifTarget(by('memory')), { type: 'open', space: 'civic', view: 'memory' });
  assert.equal(by('reminder')?.title, 'Call Ana');
  assert.deepEqual(notifTarget(by('reminder')), { type: 'open', space: 'civic', view: 'reminders' });
  assert.equal((await w.list(BLAIR)).items.some((i: any) => i.kind === 'reminder'), false, 'a reminder is its person\'s only');
  // The signal deleted: its row goes.
  delete w.ms.signals['civic|s1'];
  assert.equal((await w.list(SAM)).items.some((i: any) => i.kind === 'radar'), false);
});
