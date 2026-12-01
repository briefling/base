import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memStore } from './memstore.ts';
import { handle, type Deps } from '../src/router.ts';
import { markFirstStep, startFirstSteps } from '../src/firststeps.ts';
import { firstStepsDone, nextFirstStep } from '../../protocol/firststeps.ts';
import { HOME, startServer } from '../src/server.ts';
import { openSqliteStore } from '../src/sqlite.ts';

const BLAIR = { kind: 'human' as const, id: 'blair' };
const MINI = { kind: 'instance' as const, id: 'mini' };
const SAM = { kind: 'human' as const, id: 'sam' };
const MALLORY = { kind: 'human' as const, id: 'mallory' };

function world() {
  const ms = memStore();
  ms.spaces.civic = { id: 'civic', name: 'Civic', members: ['blair', 'sam'], trusted: ['blair', 'sam'], admins: ['blair'], defaultAgent: 'gaston', agents: ['gaston'],
    names: { blair: 'Blair', sam: 'Sam' }, version: 1 } as any;
  ms.spaces.solo = { id: 'solo', name: 'Solo', members: ['blair'], trusted: ['blair'], admins: ['blair'], defaultAgent: 'nobody', agents: ['nobody'], names: { blair: 'Blair' }, version: 1 } as any;
  ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston', 'kevin'] } as any;
  ms.admins.add('blair');
  const accounts: Record<string, string> = { 'joachim@civic.fr': 'joachim' };
  let n = 0, t = 1000;
  const sent: { to: string; f: any }[] = [];
  const deps = { store: ms.store, now: () => ++t, newId: () => `id${String(++n).padStart(4, '0')}`,
    sender: { send: async (c: string, f: any) => { sent.push({ to: c, f }); return true }, close: async () => {} },
    users: { findByEmail: async (e: string) => accounts[e] ? [accounts[e]] : [], invite: async (e: string) => { accounts[e] = `sub-${++n}`; return { id: accounts[e], created: true } },
      pending: async () => new Map(), resend: async () => false },
    agentClients: { create: async (a: string) => ({ id: `cl-${a}`, secret: 's', tokenUrl: 'https://auth.test/t' }), remove: async () => {} },
  } as unknown as Deps;
  const send = async (who: any, conn: string, frame: object) => { sent.length = 0; await handle(deps, conn, who, JSON.stringify({ v: 2, ...frame })); return sent.filter(s => s.to === conn).map(s => s.f); };
  const steps = async (space: string, who: string) => (await ms.store.getItem<any>(space, 'FSTEP', who));
  return { ms, deps, send, sent, steps };
}

test('first steps: pure helpers give the next step in order, done when the four are ticked', () => {
  assert.equal(nextFirstStep({ at: 1, done: {} }), 'agent', 'plugging in an assistant comes first');
  assert.equal(nextFirstStep({ at: 1, done: { invite: 2, lounge: 3 } }), 'agent');
  assert.equal(nextFirstStep({ at: 1, done: { agent: 2 } }), 'lounge');
  assert.equal(firstStepsDone({ at: 1, done: { invite: 2, agent: 2, lounge: 3 } }), false);
  assert.equal(firstStepsDone({ at: 1, done: { agent: 2, lounge: 3, plan: 4 } }), true, 'inviting the team is optional');
  assert.equal(nextFirstStep({ at: 1, done: { agent: 2, lounge: 3, plan: 4 } }), null, 'the optional step is never « next »');
});

test('first steps: no checklist in a space that never started one (existing spaces unchanged), nothing ticked there', async () => {
  const w = world();
  const [st] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic' });
  assert.deepEqual(st, { v: 2, type: 'firststeps.state', client_id: 'g1', space: 'civic', steps: null });
  await markFirstStep(w.deps, 'civic', 'plan');
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', kind: 'topic', text: 'Hello' });
  assert.equal(await w.steps('civic', 'blair'), null, 'a tick never creates a checklist');
  // a non-member learns nothing
  const [e] = await w.send(MALLORY, 'c-m', { type: 'firststeps.restart', client_id: 'r1', space: 'civic' });
  assert.equal(e.type, 'error');
  assert.equal(await w.steps('civic', 'mallory'), null);
});

test('first steps: started with what is already true (another member, a served agent); the Lounge ticks only the writer, to their tabs only', async () => {
  const w = world();
  const s = await startFirstSteps(w.deps, 'civic', 'blair');
  assert.deepEqual(Object.keys(s!.done).sort(), ['agent', 'invite']);
  await startFirstSteps(w.deps, 'civic', 'sam');
  await w.send(BLAIR, 'c-blair', { type: 'subscribe', spaces: ['civic'] });
  await w.send(SAM, 'c-sam', { type: 'subscribe', spaces: ['civic'] });
  w.sent.length = 0;
  await w.send(SAM, 'c-sam', { type: 'post', client_id: 'p1', space: 'civic', title: 'Work', text: 'a thread, not the Lounge' });
  assert.equal((await w.steps('civic', 'sam')).done.lounge, undefined, 'a work thread is not the Lounge');
  w.sent.length = 0;
  await handle(w.deps, 'c-sam', SAM, JSON.stringify({ v: 2, type: 'post', client_id: 'p2', space: 'civic', kind: 'topic', text: 'Bonjour tout le monde' }));
  assert.equal(typeof (await w.steps('civic', 'sam')).done.lounge, 'number');
  assert.equal((await w.steps('civic', 'blair')).done.lounge, undefined, 'only the writer\'s checklist');
  const ups = w.sent.filter(x => x.f.type === 'event' && x.f.event === 'firststeps.updated');
  assert.deepEqual(ups.map(x => x.to), ['c-sam']);
  assert.equal(ups[0].f.data.space, 'civic');
  // the Bar's General feed is the Lounge too
  await startFirstSteps(w.deps, 'civic', 'blair', true);
  await handle(w.deps, 'c-blair', BLAIR, JSON.stringify({ v: 2, type: 'post', client_id: 'p3', space: 'civic', general: true, text: 'Salut' }));
  assert.equal(typeof (await w.steps('civic', 'blair')).done.lounge, 'number');
});

test('first steps: an empty space starts blank; an invitation and an agent added tick every checklist of the space; a tick is kept once', async () => {
  const w = world();
  const s = await startFirstSteps(w.deps, 'solo', 'blair');
  assert.deepEqual(s!.done, {}, 'alone, and its agent is served by nobody');
  const [inv] = await w.send(BLAIR, 'c-blair', { type: 'space.invite', client_id: 'i1', space: 'solo', email: 'joachim@civic.fr' });
  assert.equal(inv.type, 'space.invited');
  const first = (await w.steps('solo', 'blair')).done.invite;
  assert.equal(typeof first, 'number');
  // kevin is served by an instance already: added at once
  const [ag] = await w.send(BLAIR, 'c-blair', { type: 'agent.invite', client_id: 'a1', space: 'solo', agent: 'kevin' });
  assert.equal(ag.result, 'added');
  assert.equal(typeof (await w.steps('solo', 'blair')).done.agent, 'number');
  await markFirstStep(w.deps, 'solo', 'invite');
  assert.equal((await w.steps('solo', 'blair')).done.invite, first, 'the first time is kept');
});

test('first steps: an agent joining by its link ticks « agent »', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'solo', 'blair');
  const [ag] = await w.send(BLAIR, 'c-blair', { type: 'agent.invite', client_id: 'a1', space: 'solo', agent: 'newbie' });
  assert.equal(ag.result, 'link');
  const inv = (await w.ms.store.listAgentInvites())[0];
  const [j] = await w.send({ kind: 'join', id: inv.hash }, 'c-join', { type: 'agent.join', client_id: 'j1' });
  assert.equal(j.type, 'agent.joined');
  assert.equal(typeof (await w.steps('solo', 'blair')).done.agent, 'number');
});

test('first steps: space.save — creation starts the creator\'s checklist, a member or an agent added ticks', async () => {
  const w = world();
  const [c] = await w.send(BLAIR, 'c-blair', { type: 'space.save', client_id: 's1', space: 'fresh', version: null, name: 'Fresh', about: '', members: ['blair'], trusted: ['blair'], agents: ['gaston'], defaultAgent: 'gaston' });
  assert.equal(c.type, 'space.saved', JSON.stringify(c));
  const st = await w.steps('fresh', 'blair');
  assert.deepEqual(Object.keys(st.done), ['agent'], 'gaston is served: plugged in already');
  const [u] = await w.send(BLAIR, 'c-blair', { type: 'space.save', client_id: 's2', space: 'fresh', version: c.space.version, name: 'Fresh', about: '', members: ['blair', 'sam'], trusted: ['blair'], agents: ['gaston'], defaultAgent: 'gaston' });
  assert.equal(u.type, 'space.saved', JSON.stringify(u));
  assert.equal(typeof (await w.steps('fresh', 'blair')).done.invite, 'number');
  assert.equal(await w.steps('fresh', 'sam'), null, 'the newcomer gets none by being added');
});

test('first steps: restart wipes the ticks (keeps the facts already true), answers the fresh state; get reads it', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'civic', 'blair');
  await markFirstStep(w.deps, 'civic', 'plan');
  await markFirstStep(w.deps, 'civic', 'lounge', 'blair');
  assert.equal(firstStepsDone(await w.steps('civic', 'blair')), true);
  const [r] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.restart', client_id: 'r1', space: 'civic' });
  assert.equal(r.type, 'firststeps.state');
  assert.deepEqual(Object.keys(r.steps.done).sort(), ['agent', 'invite']);
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic' });
  assert.deepEqual(g.steps, r.steps);
  // a second start without reset keeps it
  await markFirstStep(w.deps, 'civic', 'plan');
  const again = await startFirstSteps(w.deps, 'civic', 'blair');
  assert.equal(typeof again!.done.plan, 'number');
});

test('first steps: a launched plan ticks « plan » for the space', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'civic', 'blair');
  await startFirstSteps(w.deps, 'civic', 'sam');
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', kind: 'topic', text: 'Un plan ?' });
  const topic = Object.values(w.ms.threads).find((t: any) => t.kind === 'topic') as any;
  w.ms.msgs.push({ id: 'id9000', thread: topic.id, author: { kind: 'agent', id: 'gaston' }, type: 'plan', text: '', at: 5000,
    plan: { title: 'Démo', by: 'gaston', status: 'open', steps: [{ title: 'Fiche', brief: 'rédiger' }, { title: 'Choix', brief: 'choisir' }] } });
  const r = await w.send(BLAIR, 'c-blair', { type: 'action', thread: topic.id, kind: 'plan_start', msg: 'id9000' });
  assert.ok(!r.some(f => f.type === 'error'), JSON.stringify(r));
  assert.equal((w.ms.msgs.find((m: any) => m.id === 'id9000') as any).plan.status, 'running');
  assert.equal(typeof (await w.steps('civic', 'blair')).done.plan, 'number');
  assert.equal(typeof (await w.steps('civic', 'sam')).done.plan, 'number');
});

test('standalone first start: the admin\'s « Premiers pas » exists in Home; a restart keeps it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bl-fs-'));
  try {
    for (let i = 0; i < 2; i++) { const s = await startServer({ dataDir: dir, port: 0, tick: false, log: () => {}, machine: { path: '' } }); await s.close() }
    const sql = openSqliteStore(join(dir, 'briefling.db'));
    try {
      const st = await sql.store.getItem<any>(HOME, 'FSTEP', 'admin');
      assert.ok(st, 'created at the first start');
      assert.deepEqual([st.version, st.done], [1, {}]);
    } finally { sql.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
});


test('welcome: the first read with a language opens one « Bienvenue » topic for the person (agent in charge = default agent), a second read or tab reuses it; no language = none yet', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'civic', 'blair');
  const [old] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g0', space: 'civic' });
  assert.equal(old.steps.welcome, undefined, 'an older client sends no language: no topic');
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'fr' });
  const id = g.steps.welcome;
  assert.ok(id);
  const topic = w.ms.threads[id] as any;
  assert.deepEqual([topic.kind, topic.owner, topic.title, topic.welcome], ['topic', 'gaston', 'Bienvenue', { by: 'blair', lang: 'fr' }]);
  const intro = w.ms.msgs.filter((m: any) => m.thread === id);
  assert.equal(intro.length, 1);
  assert.equal(intro[0].author.kind, 'system');
  assert.match(intro[0].text, /quel est votre prénom/);
  assert.match(intro[0].text, /Gaston vous accompagne/);
  assert.doesNotMatch(intro[0].text, /Aucun assistant/, 'gaston is served by mini');
  const [g2] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g2', space: 'civic', lang: 'en' });
  assert.equal(g2.steps.welcome, id);
  assert.equal(Object.values(w.ms.threads).filter((x: any) => x.welcome).length, 1);
  const [bad] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g3', space: 'civic', lang: 'de' });
  assert.equal(bad.type, 'error');
});

test('welcome: no assistant served = the fallback line; a relaunch opens a new topic', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'solo', 'blair');
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'solo', lang: 'en' });
  const first = w.ms.msgs.find((m: any) => m.thread === g.steps.welcome) as any;
  assert.match(first.text, /No assistant is plugged in yet/);
  const [r] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.restart', client_id: 'r1', space: 'solo', lang: 'en' });
  assert.ok(r.steps.welcome && r.steps.welcome !== g.steps.welcome);
  assert.equal((w.ms.threads[r.steps.welcome] as any).title, 'Welcome');
});

test('welcome: the first name reaches the agent wrapped (no script played), names the person; later messages too', async () => {
  const w = world();
  w.ms.spaces.civic.names = { sam: 'Sam' } as any; w.ms.spaces.solo.names = {} as any; // blair has no display name yet
  await startFirstSteps(w.deps, 'civic', 'blair');
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'fr' });
  const id = g.steps.welcome;
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', thread: id, text: 'je m’appelle Blaise' });
  const first = w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')?.f;
  assert.ok(first, 'the first name wakes the agent, with no mention');
  assert.match(first.message.text, /this message is their answer: greet them by it/); assert.match(first.message.text, /Call them Blaise/);
  assert.doesNotMatch(first.message.text, /demo|agenda/i);
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === id && m.author.kind === 'agent').length, 0, 'the hub posts nothing in the agent\'s name');
  assert.equal((w.ms.threads[id] as any).welcome.named.name, 'Blaise');
  assert.equal((await w.ms.store.getSpace('civic'))!.names!.blair, 'Blaise', 'the first name becomes the display name');
  assert.equal(typeof (await w.steps('civic', 'blair')).done.lounge, 'number');
  w.sent.length = 0;
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p2', space: 'civic', thread: id, text: 'Et ensuite ?' });
  const dv = w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')?.f;
  assert.ok(dv, 'delivered to gaston with no mention');
  assert.match(dv.message.text, /never about technique/); assert.match(dv.message.text, /Call them Blaise/);
  assert.doesNotMatch(dv.message.text, /this message is their answer/);
  assert.ok(dv.message.text.endsWith('Et ensuite ?'));
  // someone else's message there is not wrapped
  w.sent.length = 0;
  await w.send(SAM, 'c-sam', { type: 'post', client_id: 'p3', space: 'civic', thread: id, text: '@gaston salut' });
  assert.equal(w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')?.f.message.text, '@gaston salut');
});

test('welcome: after the first name, briefling posts the checked plan then the agent\'s card (hub facts), once; the agent is asked to write its card', async () => {
  const w = world();
  w.ms.spaces.civic.names = {} as any;
  w.ms.spaces.civic.agents = ['gaston', 'kevin'] as any; (w.ms.spaces.civic as any).agentRoles = { kevin: 'Dev' }; (w.ms.spaces.civic as any).agentOwners = { gaston: 'sam' };
  w.ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston', 'kevin'], plugin: { version: '0.3.109', at: 1, tools: ['propose_thread', 'ask_choices', 'propose_plan', 'turn_outcome', 'space_threads', 'thread_read'] } } as any;
  await startFirstSteps(w.deps, 'civic', 'blair');
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'fr' });
  const id = g.steps.welcome;
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', thread: id, text: 'Blaise' });
  const lines = w.ms.msgs.filter((m: any) => m.thread === id && m.welcome).sort((a: any, b: any) => a.id < b.id ? -1 : 1) as any[];
  assert.deepEqual(lines.map(m => m.welcome.kind), ['plan', 'agent'], 'the plan first, then the card');
  assert.deepEqual(lines[0].welcome, { kind: 'plan', name: 'Blaise', agent: 'gaston', done: ['name'] });
  assert.equal(lines[0].author.kind, 'system'); assert.match(lines[0].text, /Bienvenue Blaise/);
  assert.deepEqual(lines[1].welcome.facts, { engine: 'hermes', version: '0.3.109', caps: ['cards', 'reading'], owner: 'sam' });
  assert.deepEqual(lines[1].welcome.others, [{ id: 'kevin', role: 'Dev', engine: 'hermes' }]);
  const dv = w.sent.find(s => s.to === 'c-mini' && s.f.type === 'deliver')?.f;
  assert.match(dv.message.text, /agent_card/); assert.match(dv.message.text, /never guess/);
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p2', space: 'civic', thread: id, text: 'Et ensuite ?' });
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === id && m.welcome).length, 2, 'posted once');
});

test('welcome: an agent no instance serves, an ACP one: the card says so', async () => {
  const { factsOf } = await import('../src/welcome.ts');
  const sp: any = { id: 's', members: ['a'], trusted: ['a'], defaultAgent: 'gaston', agents: ['gaston', 'cody'] };
  assert.deepEqual(factsOf(sp, 'gaston', []), { engine: null, caps: null });
  assert.deepEqual(factsOf(sp, 'cody', [{ id: 'm', spaces: ['s'], agents: ['cody'], plugin: { version: '0.3.67', at: 1, kind: 'acp' } } as any]), { engine: 'acp', version: '0.3.67', caps: null });
});

test('welcome: a name already chosen is kept', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'civic', 'blair');
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'en' });
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', thread: g.steps.welcome, text: 'Bob' });
  assert.equal((await w.ms.store.getSpace('civic'))!.names!.blair, 'Blair', 'kept');
  assert.equal((w.ms.threads[g.steps.welcome] as any).welcome.named.name, 'Bob');
});

test('welcome: a thread opened from a card of the welcome topic is a normal thread (no demo mark, no wrap, nothing posted at done), ticks « plan »', async () => {
  const w = world();
  await startFirstSteps(w.deps, 'civic', 'blair');
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'fr' });
  const welcome = g.steps.welcome;
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', thread: welcome, text: 'Blaise' });
  await w.send(MINI, 'c-mini', { type: 'turn.started', thread: welcome, at: Date.now() });
  const [pr] = await w.send(MINI, 'c-mini', { type: 'thread.propose', client_id: 'tp', thread: welcome, title: 'Relancer les devis', brief: 'Je relance les trois devis en attente.' });
  assert.equal(pr.type, 'ack', JSON.stringify(pr));
  await w.send(MINI, 'c-mini', { type: 'turn.ended', thread: welcome, at: Date.now() });
  const card = w.ms.msgs.find((m: any) => m.thread === welcome && m.type === 'propose') as any;
  const log: any[] = [], send0 = w.deps.sender.send;
  (w.deps.sender as any).send = async (c: string, f: any) => { if (c === 'c-mini' && f.type === 'deliver') log.push(f); return send0(c, f) };
  await w.send(BLAIR, 'c-blair', { type: 'action', thread: welcome, kind: 'promote', msg: card.id, title: card.propose.title });
  const th = Object.values(w.ms.threads).find((t: any) => t.from === welcome && t.kind !== 'topic') as any;
  assert.equal(th.demo, undefined, 'no demo mark');
  assert.equal(typeof (await w.steps('civic', 'blair')).done.plan, 'number', 'opening the card ticks « plan »');
  const go = log.find(f => f.thread === th.id);
  assert.ok(go, 'the agent starts in the thread');
  assert.doesNotMatch(go.message.text, /demo|nothing real is touched|never write or change a file/i, 'the real brief, not bridled');
  const before = w.ms.msgs.filter((m: any) => m.thread === th.id).length;
  await w.send(MINI, 'c-mini', { type: 'turn.started', thread: th.id, at: Date.now() });
  await w.send(MINI, 'c-mini', { type: 'thread.outcome', client_id: 'o1', thread: th.id, outcome: 'done' });
  await w.send(MINI, 'c-mini', { type: 'turn.ended', thread: th.id, at: Date.now() });
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === th.id && m.author.kind === 'agent' && m.type !== 'text').length, 0, 'done posts no applet or reminder card');
  assert.ok(w.ms.msgs.filter((m: any) => m.thread === th.id).length - before <= 1, 'at most the outcome line');
});

test('first steps: « Suivi de board projets » is optional, ticked when a board is attached, already true when one is', async () => {
  const w = world();
  const s = await startFirstSteps(w.deps, 'civic', 'blair');
  assert.equal(s!.done.board, undefined);
  await markFirstStep(w.deps, 'civic', 'board');
  assert.equal(typeof (await w.steps('civic', 'blair')).done.board, 'number', 'space-wide: every checklist of the space');
  const sp = await w.deps.store.getSpace('solo');
  await w.deps.store.setSpaceGitlab('solo', true);
  assert.equal(typeof (await startFirstSteps(w.deps, 'solo', 'blair', true))!.done.board, 'number', 'a GitLab connection already there');
  assert.ok(sp);
});

async function namedTopic(w: any, acp = false) {
  w.ms.instances.mini = { id: 'mini', spaces: ['civic'], agents: ['gaston'], plugin: { version: acp ? '0.3.67' : '0.3.109', at: 1, ...(acp ? { kind: 'acp' } : {}) } } as any;
  await startFirstSteps(w.deps, 'civic', 'blair');
  await w.ms.store.putSub('civic', { connId: 'c-mini', kind: 'instance', principal: 'mini' } as any);
  await w.ms.store.putSub('civic', { connId: 'c-tab', kind: 'human', principal: 'blair' } as any);
  const [g] = await w.send(BLAIR, 'c-blair', { type: 'firststeps.get', client_id: 'g1', space: 'civic', lang: 'fr' });
  const id = g.steps.welcome;
  const log: any[] = []; const send0 = w.deps.sender.send; w.deps.sender.send = async (c: string, f: any) => { log.push({ to: c, f }); return send0(c, f) };
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p1', space: 'civic', thread: id, text: 'Blaise' });
  let at = 100;
  const turn = async (fn?: () => Promise<void>) => { at += 10; await w.send(MINI, 'c-mini', { type: 'turn.started', thread: id, at }); if (fn) await fn(); at += 1; await w.send(MINI, 'c-mini', { type: 'turn.ended', thread: id, at }); };
  const plan = () => (w.ms.msgs.find((m: any) => m.thread === id && m.welcome?.kind === 'plan') as any).welcome;
  const delivered = () => log.filter(s => s.to === 'c-mini' && s.f.type === 'deliver').at(-1)?.f.message.text as string;
  return { id, turn, plan, delivered, log };
}
const card = (thread: string, label: string) => ({ type: 'ask.choices', thread, client_id: 'k' + label, text: '', items: [{ label, q: 'Je lirais tes mails pour toi.', options: ['Oui, tu peux', 'Non'] }] });

test('welcome access: the presentation ticks « here is », the next message carries the access rules (one green-light card each, nothing before a yes)', async () => {
  const w = world();
  const t = await namedTopic(w);
  await t.turn();
  assert.deepEqual(t.plan().done, ['name', 'agent'], 'the agent presented itself: « access » in progress');
  assert.ok(!/one green light each/.test(t.delivered()), 'the first-name message has no access rules');
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p2', space: 'civic', thread: t.id, text: 'Ok, vas-y' });
  assert.match(t.delivered(), /open your access, one green light each/); assert.match(t.delivered(), /use or install nothing before a « yes »/);
  assert.match(t.delivered(), /Auditer mon usage/); assert.match(t.delivered(), /30 derniers jours/); assert.match(t.delivered(), /3 to 5 actionable insights/);
  assert.match(t.delivered(), /gh or glab/); assert.ok(!/Install Hermes|Installer Hermes/.test(t.delivered()), 'no Hermes install offer any more');
  // a turn that leaves a card open waits; the answer reaches the agent with the rules; a turn with no card open then closes the step
  await t.turn(async () => { await w.send(MINI, 'c-mini', card(t.id, 'Ta boîte mail')); });
  assert.deepEqual(t.plan().done, ['name', 'agent'], 'a card is open: the step waits for the answer');
  const ask = w.ms.msgs.find((m: any) => m.thread === t.id && m.type === 'ask') as any;
  await w.send(BLAIR, 'c-blair', { type: 'answer', client_id: 'a1', thread: t.id, ask_id: ask.id, option: 'Ta boîte mail: Non' });
  assert.match(t.delivered(), /one green light each/, 'the answer is delivered with the step rules');
  await t.turn();
  assert.deepEqual(t.plan().done, ['name', 'agent', 'access']); assert.equal(t.plan().skipped, undefined);
  const upd = t.log.filter(s => s.f.event === 'message.updated' && s.f.data.welcome?.kind === 'plan');
  assert.ok(upd.length >= 2, 'the plan line is updated in place, live');
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === t.id && m.welcome?.kind === 'plan').length, 1);
});

test('welcome access: an agent with no card says so, the step is marked skipped; an ACP agent gets the same audit card', async () => {
  const w = world();
  const t = await namedTopic(w, true);
  await t.turn();
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p2', space: 'civic', thread: t.id, text: 'Ok' });
  assert.match(t.delivered(), /Your FIRST card offers an audit/); assert.match(t.delivered(), /Auditer mon usage/);
  assert.ok(!/Installer Hermes|cua-driver/.test(t.delivered()));
  await t.turn(async () => { await w.send(MINI, 'c-mini', { type: 'message.final', thread: t.id, msg_id: 'r1', text: 'Je ne peux rien installer ici.', rev: 1 }); });
  assert.deepEqual([t.plan().done, t.plan().skipped], [['name', 'agent'], ['access']]);
  const { planRows } = await import('../../protocol/welcome.ts');
  assert.deepEqual(planRows(t.plan().done, t.plan().skipped).map(r => r.state), ['done', 'done', 'skipped', 'now', 'todo']);
  await t.turn(); // later turns change nothing
  assert.deepEqual(t.plan().skipped, ['access']);
});

async function toTask(w: any) {
  const t = await namedTopic(w);
  await t.turn();
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p2', space: 'civic', thread: t.id, text: 'Ok' });
  await t.turn(async () => { await w.send(MINI, 'c-mini', card(t.id, 'Ta boîte mail')); });
  const ask = w.ms.msgs.find((m: any) => m.thread === t.id && m.type === 'ask') as any;
  await w.send(BLAIR, 'c-blair', { type: 'answer', client_id: 'a1', thread: t.id, ask_id: ask.id, option: 'Ta boîte mail: Oui, tu peux' });
  await t.turn();
  const tc = () => w.ms.msgs.find((m: any) => m.thread === t.id && m.welcome?.kind === 'task') as any;
  return { ...t, tc };
}

test('welcome task: the access step closed posts « What shall we start with? » once (3 examples), the next message carries the task rules', async () => {
  const w = world();
  const t = await toTask(w);
  assert.deepEqual(t.plan().done, ['name', 'agent', 'access']);
  assert.equal(t.tc().welcome.examples.length, 3);
  assert.equal(w.ms.threads[t.id].welcome.taskCard, t.tc().id);
  await t.turn();
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === t.id && m.welcome?.kind === 'task').length, 1, 'once');
  await w.send(BLAIR, 'c-blair', { type: 'post', client_id: 'p3', space: 'civic', thread: t.id, text: 'Relance mes devis' });
  assert.match(t.delivered(), /a first real task/); assert.match(t.delivered(), /pick it on the card/);
});

test('welcome task: a pick opens a NORMAL thread, the person\'s message reaches the agent with no wrap, done posts nothing and ticks « task »', async () => {
  const w = world();
  const t = await toTask(w);
  const T0 = Date.now() + 1000;
  const [e] = await w.send(SAM, 'c-sam', { type: 'welcome.task', client_id: 'x', thread: t.id, msg: t.tc().id, pick: 0 });
  assert.equal(e.code, 'forbidden', 'only the person it is for');
  const [bad] = await w.send(BLAIR, 'c-blair', { type: 'welcome.task', client_id: 'x', thread: t.id, msg: 'other', pick: 0 });
  assert.equal(bad.code, 'forbidden', 'only on its card');
  t.log.length = 0;
  const [ack] = await w.send(BLAIR, 'c-blair', { type: 'welcome.task', client_id: 'k1', thread: t.id, msg: t.tc().id, text: '  Relance les trois devis en attente  ' });
  assert.equal(ack.type, 'ack', JSON.stringify(ack));
  const th = w.ms.threads[ack.thread] as any;
  assert.equal(th.kind, undefined, 'a thread, not a topic'); assert.equal(th.owner, 'gaston'); assert.equal(th.from, t.id);
  assert.equal(th.welcome, undefined); assert.equal(th.demo, undefined);
  const first = w.ms.msgs.find((m: any) => m.thread === th.id) as any;
  assert.deepEqual([first.author, first.text], [{ kind: 'human', id: 'blair' }, 'Relance les trois devis en attente'], 'their own words, signed by them');
  const go = t.log.filter(s => s.to === 'c-mini' && s.f.type === 'deliver' && s.f.thread === th.id);
  assert.equal(go.length, 1, 'the agent starts at once');
  assert.equal(go[0].f.message.text, 'Relance les trois devis en attente', 'delivered as typed: no welcome or demo wrap');
  assert.doesNotMatch(JSON.stringify(go[0].f), /Welcome topic|demo|nothing real is touched|one green light each/i);
  assert.deepEqual(t.tc().welcome.opened, { thread: th.id, title: 'Relance les trois devis en attente' }, 'the card links to it');
  const [again] = await w.send(BLAIR, 'c-blair', { type: 'welcome.task', client_id: 'k2', thread: t.id, msg: t.tc().id, pick: 1 });
  assert.equal(again.code, 'stale', 'once');
  assert.equal(typeof (await w.steps('civic', 'blair')).done.plan, 'number');
  // a later message in the thread is not wrapped either
  await w.send(MINI, 'c-mini', { type: 'turn.started', thread: th.id, at: T0 + 1 });
  await w.send(MINI, 'c-mini', { type: 'message.final', thread: th.id, msg_id: 'r9', text: 'Je regarde.', rev: 1 });
  await w.send(MINI, 'c-mini', { type: 'turn.ended', thread: th.id, at: T0 + 2 });
  const before = w.ms.msgs.filter((m: any) => m.thread === th.id).length, topicBefore = w.ms.msgs.filter((m: any) => m.thread === t.id).length;
  await w.send(MINI, 'c-mini', { type: 'turn.started', thread: th.id, at: T0 + 3 });
  const [o] = await w.send(MINI, 'c-mini', { type: 'thread.outcome', client_id: 'o1', thread: th.id, outcome: 'done' });
  assert.equal(o.type, 'ack', JSON.stringify(o));
  await w.send(MINI, 'c-mini', { type: 'turn.ended', thread: th.id, at: T0 + 4 });
  assert.ok(w.ms.msgs.filter((m: any) => m.thread === th.id).length - before <= 1, 'done posts nothing more (at most the outcome line)');
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === th.id && m.author.kind === 'agent' && m.type !== 'text').length, 0);
  assert.deepEqual(t.plan().done, ['name', 'agent', 'access', 'task'], '« a first real task » ticked on the plan');
  assert.equal(w.ms.msgs.filter((m: any) => m.thread === t.id).length, topicBefore, 'nothing new posted in the topic either (the plan line is updated in place)');
});

test('welcome arrival: « newcomer: name + agent » goes to the Bar for the other leads, notified, once; alone in the space = nothing', async () => {
  const w = world();
  const t = await namedTopic(w);
  const gen = w.ms.msgs.filter((m: any) => m.thread === 'general-civic' && m.welcome?.kind === 'arrival') as any[];
  assert.equal(gen.length, 1);
  assert.deepEqual([gen[0].welcome.name, gen[0].welcome.agent, gen[0].welcome.person, gen[0].welcome.topic], ['Blaise', 'gaston', 'blair', t.id]);
  const ev = t.log.find(s => s.f.event === 'message.created' && s.f.data.id === gen[0].id);
  assert.deepEqual(ev.f.notify, ['sam'], 'the other lead is notified, not the newcomer');
  assert.equal(w.ms.threads['general-civic'].general, true);
  const w2 = world();
  w2.ms.spaces.civic.trusted = ['blair'];
  await namedTopic(w2);
  assert.equal(w2.ms.msgs.filter((m: any) => m.welcome?.kind === 'arrival').length, 0, 'no other lead: nothing');
});
