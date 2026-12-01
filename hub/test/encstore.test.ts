// Content sealed at the Store boundary (hub/src/encstore.ts): the whole Store contract through the decorator (SQLite,
// the fake store, DynamoDB when STORE_CONTRACT_TABLE names a disposable table), then what the decorator promises: a
// new row holds no clear text (read raw, and on the SQLite file itself), a row written before reads as it was, a
// sealed value moved elsewhere does not open, a write with no space record stays clear and says so.
import type { PilotItem } from '../src/pilot.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeContract } from './store-contract.ts';
import { memStore } from './memstore.ts';
import { openSqliteStore } from '../src/sqlite.ts';
import { Crypt, fileMasterKey, type KeyStore } from '../src/crypt.ts';
import { ENC, encryptedStore, isSealed } from '../src/encstore.ts';
import { sealSnapshot, openSnapshot, SNAP_MAGIC } from '../src/searchsnap.ts';
import type { Store } from '../src/router.ts';

const tmp = mkdtempSync(join(tmpdir(), 'briefling-enc-'));
const master = fileMasterKey(join(tmp, 'master.key'));

/** Keys for any space (the contract writes to spaces it never creates): every content write is really sealed. */
function anyKeys(): KeyStore {
  const m = new Map<string, string>();
  return { async getSpaceKey(s) { return m.get(s) ?? null }, async putSpaceKey(s, w) { if (m.has(s)) return false; m.set(s, w); return true } };
}
/** A Crypt that counts the seals (create = true) and the opens of sealed rows (create = false). */
class Counting extends Crypt {
  seals = 0; opens = 0;
  override async dataKey(space: string, create: boolean) { if (create) this.seals++; else this.opens++; return super.dataKey(space, create) }
}

function contractThrough(name: string, inner: () => { store: Store; seedAdmin(u: string): Promise<void>; seedPilot(p: PilotItem): Promise<void>; close?(): Promise<void> }, quirks: Record<string, string> = {}) {
  const c: { crypt?: Counting } = {};
  storeContract(name, async () => {
    const b = inner();
    c.crypt = new Counting(anyKeys(), master);
    return { ...b, store: encryptedStore(b.store, c.crypt, { log: () => {} }) };
  }, quirks);
  test(`${name} › the contract really went through sealed rows`, () => {
    assert.ok(c.crypt!.seals > 60, `seals: ${c.crypt!.seals}`);
    assert.ok(c.crypt!.opens > 60, `opens of sealed rows: ${c.crypt!.opens}`);
  });
}

contractThrough('sqlite+enc', () => { const s = openSqliteStore(':memory:'); return { store: s.store, seedAdmin: async u => s.seedAdmin(u),
  seedPilot: async p => void s.db.prepare('INSERT INTO items (pk, sk, doc, ttl) VALUES (?, ?, ?, ?)').run(p.pk, p.sk, JSON.stringify(p), p.ttl ?? null), close: async () => s.close() } });
contractThrough('memory+enc', () => { const m = memStore(); return { store: m.store, seedAdmin: async u => { m.admins.add(u) }, seedPilot: async p => { m.pilots[p.id] = structuredClone(p) } } }, {
  // Same divergences as store-mem.test.ts (the fake's own order), unrelated to sealing.
  'lastMessages: sorted by message id, whatever the write order': 'the fake keeps write order',
  'lastMessages: before an unknown id = the messages with a smaller id': 'the fake finds `before` by position',
});

const table = process.env.STORE_CONTRACT_TABLE;
let dynamo: { store: Store; raw(pk: string, sk: string): Promise<any>; seedAdmin(u: string): Promise<void>; seedPilot(p: PilotItem): Promise<void> } | null = null;
if (table) {
  if (/prod/i.test(table)) throw new Error(`refusing to run the Store contract on ${table}`);
  process.env.TABLE = table;
  delete process.env.KMS_KEY; // the raw aws.ts store, sealed here with the local master key
  const { store } = await import('../src/aws.ts');
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  dynamo = {
    store,
    raw: async (pk, sk) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk } }))).Item,
    seedAdmin: async u => { await doc.send(new UpdateCommand({ TableName: table, Key: { pk: 'INDEX', sk: 'ADMINS' }, UpdateExpression: 'ADD #u :u',
      ExpressionAttributeNames: { '#u': 'users' }, ExpressionAttributeValues: { ':u': new Set([u]) } })) },
    seedPilot: async p => { await doc.send(new PutCommand({ TableName: table, Item: p })) },
  };
  contractThrough('dynamodb+enc', () => ({ store: dynamo!.store, seedAdmin: dynamo!.seedAdmin, seedPilot: dynamo!.seedPilot }), {
    'message: a rewrite at the creation time is not reported as created': 'aws.ts compares `at` (same divergence as store-dynamo.test.ts)',
  });
} else test('dynamodb+enc › skipped (STORE_CONTRACT_TABLE unset)', { skip: true }, () => {});

// ---------------------------------------------------------------- the promises, on each real backend
const R = `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let k = 0;
const uid = (w: string) => `${R}${w}${++k}`;
const mid = (n: number) => `${R}m${String(n).padStart(6, '0')}`;
const SECRET = 'Le contrat Dupont est signé à 42 000 €';
const has = (x: unknown, s = SECRET) => JSON.stringify(x ?? null).includes(s);

interface Raw { inner: Store; dump?(): string; row?(pk: string, sk: string): Promise<any> }

function promises(name: string, open: () => Promise<Raw>) {
  let b: Raw, s: Store, logs: { event: string; data: Record<string, unknown> }[];
  const space = async () => {
    const sp = uid('s');
    await b.inner.createSpace({ id: sp, name: sp, members: ['blair'], trusted: ['blair'], agents: ['gaston'], defaultAgent: 'gaston', version: 1 } as any);
    return sp;
  };
  const thread = (id: string, sp: string, x: Record<string, unknown> = {}): any => ({ id, space: sp, title: `Titre ${SECRET}`, owner: 'gaston', state: 'idle',
    updatedAt: Date.now(), version: 1, lastTurnAt: 0, facts: { turnActive: false, pendingAsk: null, manual: null, outcome: { kind: 'waiting', action: `Relis ${SECRET}`, at: 1 } }, ...x });
  const msg = (th: string, id: string, x: Record<string, unknown> = {}): any => ({ id, thread: th, author: { kind: 'human', id: 'blair' }, type: 'text', text: SECRET, at: Date.now(), ...x });

  test(`${name} › open`, async () => {
    b = await open(); logs = [];
    s = encryptedStore(b.inner, new Crypt(b.inner, master), { log: (event, data) => logs.push({ event, data }) });
  });

  test(`${name} › a new thread and its message hold no clear text; the hub reads them clear`, async () => {
    const sp = await space(), th = uid('t'), id = mid(1);
    assert.equal(await s.putThread(thread(th, sp, { kind: 'topic', text: SECRET, last: { author: 'blair', text: SECRET, at: 1 }, heading: { text: SECRET, by: { kind: 'agent', id: 'gaston' }, at: 1 } }), null), true);
    const card = { ask: { id: 'q', options: [SECRET, 'Non'], items: [{ label: 'Choix', q: SECRET, options: [SECRET, 'B'] }] },
      propose: { title: SECRET, status: 'open', by: 'gaston', brief: SECRET, context: SECRET },
      plan: { title: SECRET, steps: [{ title: SECRET, brief: SECRET }], by: 'gaston', status: 'open' }, newIssue: { repo: 'o/r', title: SECRET, body: SECRET, by: 'gaston', status: 'open' },
      replyTo: { id: 'm0', author: { kind: 'human', id: 'blair' }, name: 'Blair', text: SECRET } };
    const w = msg(th, id, card);
    const before = structuredClone(w);
    const r = await s.upsertMessage(w);
    assert.deepEqual(w, before, 'the caller\'s object is never sealed in place');
    assert.equal(r!.message.text, SECRET);
    // raw: through the backend without the decorator
    const rawMsg = await b.inner.getMessage(th, id);
    assert.ok(isSealed(rawMsg!.text), 'text sealed');
    assert.equal(has(rawMsg), false, 'no clear content in the raw message');
    assert.equal(rawMsg!.id, id); assert.equal(rawMsg!.thread, th); assert.equal(rawMsg!.ask!.id, 'q'); assert.equal(rawMsg!.propose!.status, 'open');
    const rawThread = await b.inner.getThread(th);
    assert.equal(has(rawThread), false, 'no clear content in the raw thread');
    assert.equal(rawThread!.space, sp); assert.equal(rawThread!.state, 'idle');
    const rawIndex = (await b.inner.pageThreads(sp, 10, null)).threads;
    assert.equal(rawIndex.length, 1); assert.equal(has(rawIndex), false, 'nor in the thread index row');
    // clear through the decorator, everywhere
    const got = await s.getMessage(th, id);
    assert.deepEqual(got, { ...rawMsg, ...card, text: SECRET, ask: { ...rawMsg!.ask, ...card.ask } });
    assert.equal((await s.lastMessages(th, 5))[0].plan!.steps[0].brief, SECRET);
    const t = await s.getThread(th);
    assert.equal(t!.title, `Titre ${SECRET}`); assert.equal(t!.last!.text, SECRET); assert.equal(t!.heading!.text, SECRET); assert.equal(t!.facts.outcome!.action, `Relis ${SECRET}`);
    const page = (await s.pageThreads(sp, 10, null)).threads[0];
    assert.equal(page.title, `Titre ${SECRET}`); assert.equal(page.outcome!.action, `Relis ${SECRET}`, 'the index copy of facts.outcome opens');
    assert.equal((await s.listThreads(sp, 0))[0].title, `Titre ${SECRET}`);
    assert.equal((await s.threadsByIds(sp, [th]))[0].text, SECRET);
    assert.deepEqual((await s.threadActivity(th)).messages.map(m => m.proposed?.title), [SECRET]);
    if (b.dump) assert.equal(b.dump().includes(SECRET), false, 'the database files never hold the clear text');
    if (b.row) {
      assert.equal(has(await b.row(`THREAD#${th}`, `MSG#${id}`)), false, 'DynamoDB item of the message');
      assert.equal(has(await b.row(`THREAD#${th}`, 'META')), false, 'DynamoDB item of the thread');
      assert.equal(has(await b.row(`SPACE#${sp}`, `THREAD#${th}`)), false, 'DynamoDB index item');
    }
  });

  test(`${name} › edit, poll vote and erasure keep working on a sealed message`, async () => {
    const sp = await space(), th = uid('t'), id = mid(2);
    await s.putThread(thread(th, sp), null);
    await s.upsertMessage(msg(th, id, { ask: { id: 'p', options: ['A', 'B'], poll: { votes: {} } } }));
    const ed = await s.upsertMessage(msg(th, id, { text: `${SECRET} (bis)`, rev: 1, edited: 5, ask: { id: 'p', options: ['A', 'B'], poll: { votes: {} } } }));
    assert.equal(ed!.message.text, `${SECRET} (bis)`);
    const v = await s.pollWrite(th, id, { key: 'blair', vote: { choices: [0] } as any });
    assert.deepEqual(v!.ask!.options, ['A', 'B']); assert.deepEqual(v!.ask!.poll!.votes, { blair: { choices: [0] } });
    const gone = await s.eraseMessage(th, id, 3, { at: 9, by: 'blair' });
    assert.equal(gone!.text, ''); assert.deepEqual((await s.getMessage(th, id))!.deleted, { at: 9, by: 'blair' });
  });

  test(`${name} › a row written before (clear, no mark) reads as it is`, async () => {
    const sp = await space(), th = uid('t'), id = mid(3);
    await b.inner.putThread(thread(th, sp), null);
    await b.inner.upsertMessage(msg(th, id));
    await b.inner.putSummary({ thread: th, at: 1, status: SECRET, decisions: [SECRET], next_steps: [], waiting_on: null });
    assert.equal((await s.getMessage(th, id))!.text, SECRET);
    assert.equal((await s.getThread(th))!.title, `Titre ${SECRET}`);
    assert.equal((await s.getSummary(th))!.status, SECRET);
    // then a new write of the same rows seals them
    await s.upsertMessage(msg(th, id, { rev: 1, text: `${SECRET} 2` }));
    assert.ok(isSealed((await b.inner.getMessage(th, id))!.text));
    assert.equal((await s.getMessage(th, id))!.text, `${SECRET} 2`);
  });

  test(`${name} › summary, memory, lead, agent card, exchange, mail, correspondent, event: sealed, read clear`, async () => {
    const sp = await space(), th = uid('t');
    await s.putThread(thread(th, sp), null);
    const sum = { thread: th, at: 2, status: SECRET, decisions: [SECRET], next_steps: [{ who: 'Nadia', what: SECRET }], waiting_on: SECRET };
    assert.equal(await s.putSummary(sum), true);
    assert.equal(has(await b.inner.getSummary(th)), false); assert.deepEqual(await s.getSummary(th), sum);
    const mem: any = { id: uid('mem'), space: sp, text: SECRET, kind: 'fact', sources: [SECRET], author: 'gaston', thread: th, by: 'blair', at: 1, status: 'published', gate: 'auto', title: SECRET, tags: ['hub'], version: 1 };
    assert.equal(await s.putMemory(mem, null), true);
    assert.equal(has(await b.inner.getMemory(sp, mem.id)), false); assert.deepEqual(await s.getMemory(sp, mem.id), mem); assert.deepEqual(await s.listMemory(sp), [mem]);
    const lead = { id: uid('l'), space: sp, from: th, fromTitle: SECRET, agent: 'gaston', who: 'Nadia', what: SECRET, at: 1, version: 1 };
    await s.putItem(sp, 'LEAD', lead, null);
    assert.equal(has(await b.inner.getItem(sp, 'LEAD', lead.id)), false); assert.deepEqual(await s.getItem(sp, 'LEAD', lead.id), lead); assert.deepEqual(await s.listItems(sp, 'LEAD'), [lead]);
    const card = { id: 'gaston', text: SECRET, at: 1, by: 'gaston', byKind: 'agent', version: 1 };
    await s.putItem(sp, 'AGENTCARD', card, null);
    assert.equal(has(await b.inner.getItem(sp, 'AGENTCARD', 'gaston')), false); assert.deepEqual(await s.getItem(sp, 'AGENTCARD', 'gaston'), card);
    const other = { id: 'x', note: SECRET, version: 1 }; // a kind without content paths: as it is
    await s.putItem(sp, 'APPIN', other, null); assert.deepEqual(await b.inner.getItem(sp, 'APPIN', 'x'), other);
    const ex: any = { id: uid('x'), space: sp, subject: SECRET, correspondent: 'c1', contact: { name: 'Dupont', addr: 'dupont@example.com' }, state: 'open', count: 1, firstAt: 1, lastAt: 1, source: 'agent:gaston', at: 1,
      summary: { status: SECRET, decisions: [SECRET], through: 'm', throughAt: 1, agent: 'gaston', at: 1 }, requests: [{ id: 'r1', what: SECRET, side: 'us', mail: 'm', at: 1 }], version: 1 };
    assert.equal(await s.putExchange(ex, null), true);
    assert.equal(has(await b.inner.getExchange(sp, ex.id)), false); assert.equal(has(await b.inner.getExchange(sp, ex.id), 'dupont@example.com'), false);
    assert.deepEqual(await s.getExchange(sp, ex.id), ex); assert.deepEqual(await s.listExchanges(sp), [ex]);
    const mail: any = { id: uid('mail'), space: sp, exchange: ex.id, messageId: '<a@b>', from: { name: 'Dupont', addr: 'dupont@example.com' }, to: [{ addr: 'nadia@example.com' }], date: 5, subject: SECRET, dir: 'in', body: SECRET, size: 10, source: 'agent:gaston', at: 1 };
    assert.equal(await s.putExchangeMail(mail), true);
    const rawMails = await b.inner.listExchangeMails(sp, ex.id);
    assert.equal(has(rawMails), false); assert.equal(has(rawMails, 'dupont@example.com'), false); assert.equal(rawMails[0].messageId, '<a@b>');
    assert.deepEqual(await s.listExchangeMails(sp, ex.id), [mail]); assert.equal(await s.getMailOwner(sp, mail.id), ex.id);
    const corr: any = { id: uid('c'), space: sp, name: 'Dupont', company: 'Dupont SA', role: 'client', addrs: ['dupont@example.com'], version: 1 };
    assert.equal(await s.putCorrespondent(corr, null), true);
    assert.equal(has(await b.inner.listCorrespondents(sp), 'dupont@example.com'), false); assert.deepEqual(await s.listCorrespondents(sp), [corr]);
    await s.putEvent(th, 'e1', { at: 3, kind: 'outcome', agent: 'gaston', outcome: 'waiting', action: SECRET });
    await s.putEvent(th, 'e2', { at: 4, kind: 'turn', agent: 'gaston', phase: 'start' });
    assert.equal(has((await b.inner.threadDetails(th)).events), false);
    assert.deepEqual((await s.threadDetails(th)).events.map(e => 'action' in e ? e.action : e.kind), [SECRET, 'turn']);
  });

  test(`${name} › a sealed value moved to another row, field or space does not open`, async () => {
    const sp = await space(), sp2 = await space(), th = uid('t'), th2 = uid('t');
    await s.putThread(thread(th, sp), null); await s.putThread(thread(th2, sp), null);
    await s.upsertMessage(msg(th, mid(10)));
    const sealed = (await b.inner.getMessage(th, mid(10)))!.text;
    await b.inner.upsertMessage(msg(th, mid(11), { text: sealed })); // same thread, another message
    await assert.rejects(s.getMessage(th, mid(11)), /cannot open/);
    await b.inner.upsertMessage(msg(th, mid(12), { text: 'x', propose: { title: sealed, status: 'open', by: 'gaston' } })); // another field
    await assert.rejects(s.getMessage(th, mid(12)), /cannot open/);
    await s.putThread(thread(uid('t'), sp2), null); // sp2 has its own key
    const t2: any = await b.inner.getThread(th2);
    await b.inner.putThread({ ...t2, space: sp2, version: 2 }, 1); // its own sealed title, under another space
    await assert.rejects(s.getThread(th2), /cannot open/);
  });

  test(`${name} › a message of a thread with no record, a space with no record: written clear, logged`, async () => {
    logs.length = 0;
    await s.upsertMessage(msg(uid('orphan'), mid(20)));
    const th = uid('t');
    await s.putThread(thread(th, uid('nospace')), null);
    assert.deepEqual(logs.map(l => [l.event, l.data.why]), [['crypt_clear', 'no_space'], ['crypt_clear', 'no_space_record']]);
    assert.equal((await b.inner.getThread(th))!.title, `Titre ${SECRET}`);
  });

  test(`${name} › search reads the clear texts and titles`, async () => {
    const sp = await space(), th = uid('t');
    await s.putThread(thread(th, sp), null);
    await s.upsertMessage(msg(th, mid(30), { text: `aiguille ${SECRET}` }));
    const r = await s.searchCorpus([sp]);
    assert.deepEqual(r.threads.map(t => t.title), [`Titre ${SECRET}`]);
    const m = r.messages.find(x => x.id === mid(30));
    assert.equal(m?.text, `aiguille ${SECRET}`);
    assert.ok(m!.folded === undefined || m!.folded.includes('aiguille'), 'never a fold of the sealed text');
  });
}

promises('sqlite-file', async () => {
  const dir = mkdtempSync(join(tmp, 'db-'));
  const sq = openSqliteStore(join(dir, 'briefling.db'));
  return { inner: sq.store, dump: () => readdirSync(dir).map(f => readFileSync(join(dir, f)).toString('utf8')).join('') };
});
if (dynamo) promises('dynamodb', async () => ({ inner: dynamo!.store, row: dynamo!.raw }));

test('search snapshot: sealed in one block with the space key, an older clear one still read', async () => {
  const keys = anyKeys(), crypt = new Crypt(keys, master);
  const gz = Buffer.from(`gzip ${SECRET}`);
  const sealed = await sealSnapshot(crypt, 'sp1', gz);
  assert.ok(sealed.subarray(0, SNAP_MAGIC.length).equals(SNAP_MAGIC));
  assert.equal(sealed.includes(Buffer.from(SECRET)), false);
  assert.deepEqual(await openSnapshot(crypt, 'sp1', sealed), gz);
  assert.deepEqual(await openSnapshot(crypt, 'sp1', gz), gz, 'written before: read as it is');
  assert.deepEqual(await sealSnapshot(null, 'sp1', gz), gz, 'no platform key: unchanged');
  await assert.rejects(openSnapshot(null, 'sp1', sealed), /no KMS_KEY/);
  await keys.putSpaceKey('sp2', (await keys.getSpaceKey('sp1'))!);
  await assert.rejects(openSnapshot(crypt, 'sp2', sealed), 'another space does not open it');
});

test('the mark: a control character no typed text starts with', () => {
  assert.equal(ENC.charCodeAt(0), 1);
  assert.equal(isSealed('enc:abc'), false);
});

test('cleanup', () => rmSync(tmp, { recursive: true, force: true }));
