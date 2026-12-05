// Encryption of a space's NEW content at the Store boundary (plan « Chiffrement du nouveau contenu par space », step 2).
// `encryptedStore(store, crypt)` wraps any backend of the `Store` interface (hub/src/router.ts): DynamoDB (aws.ts) and
// SQLite (sqlite.ts) go through the same code. Writes seal the content strings listed below with the space's data key
// (hub/src/crypt.ts); reads open the sealed ones and return the others as they are (rows written before this step).
//
// The mark is per string, not per row: a sealed string is ENC + base64(AES-256-GCM). Per string because the backends
// read and write parts of a row on their own (aws.ts projections in listThreads / threadActivity / the search delta,
// pollWrite's nested vote, eraseMessage's empty text, the thread index row copied from the thread): a row-level flag
// would be missing from those partial reads, or wrong after a partial write. Only content strings are sealed: ids,
// keys, states, dates and versions stay clear, so conditions, indexes and sorting work as before.
//
// AAD = (space, logical row, field): a sealed value moved to another row, field or space does not open. The logical
// row (`MSG#<thread>#<id>`, `THREAD#<id>`...) is the same whatever the backend's physical keys, so the thread index
// row (same thread, other key) opens like the thread itself.
//
// A write the hub cannot seal (a message of a thread that has no record, a space without `SPACE#/META`) stays clear
// and is logged `crypt_clear`: there is no space to hold a key, and refusing it would break the write path.
import { NoSpaceError, openWith, sealWith, type Crypt } from './crypt.ts';
import type { Store } from './router.ts';

/** Mark of a sealed string. Starts with a control character: never the start of text a client or agent typed before
 *  this step (and after it, every such text is sealed in turn, so the mark is never ambiguous for a new row). */
export const ENC = '\u0001enc:';
export const isSealed = (s: unknown): s is string => typeof s === 'string' && s.startsWith(ENC);

/** Content paths of a row: dot-separated, `*` = every element of an array (or value of an object); `path=label` = the
 *  AAD field label is `label` (a field the backend copies under another name, e.g. facts.outcome -> outcome). */
export type Spec = readonly string[];

export const MESSAGE: Spec = ['text', 'ask.options.*', 'ask.items.*.label', 'ask.items.*.q', 'ask.items.*.options.*',
  'propose.title', 'propose.why', 'propose.brief', 'propose.context', 'propose.after.*.title', 'about.text', 'about.base', 'about.why',
  'newAction.rule', 'newAction.why', 'applet.draft.name', 'applet.draft.instruction', 'applet.draft.description', 'applet.why',
  'reminder.title', 'reminder.notes', 'reminder.why', 'doc.title', 'newIssue.title', 'newIssue.body',
  'plan.title', 'plan.why', 'plan.context', 'plan.steps.*.title', 'plan.steps.*.brief', 'elevation.reason', 'replyTo.text'];
export const THREAD: Spec = ['title', 'text', 'last.text', 'heading.text', 'facts.outcome.action', 'outcome.action=facts.outcome.action',
  'applet.name', 'applet.instruction', 'nextOpened.*.text', 'background.tasks.*.goal', 'after.*.title'];
export const SUMMARY: Spec = ['status', 'decisions.*', 'next_steps.*.who', 'next_steps.*.what', 'waiting_on'];
export const EVENT: Spec = ['action'];
export const MEMORY: Spec = ['text', 'title', 'sources.*', 'review.why'];
export const EXCHANGE: Spec = ['subject', 'contact.name', 'contact.addr', 'summary.status', 'summary.decisions.*', 'requests.*.what'];
export const MAIL: Spec = ['subject', 'body', 'from.name', 'from.addr', 'to.*.name', 'to.*.addr', 'cc.*.name', 'cc.*.addr'];
export const CORRESPONDENT: Spec = ['name', 'company', 'addrs.*'];
/** Generic space items (`putItem` kind) that carry content: leads, agents' identity cards, documents' titles (their
 *  texts are files, step 3). */
export const ITEMS: Record<string, Spec> = { LEAD: ['what', 'who', 'fromTitle'], AGENTCARD: ['text'], DOC: ['title'] };

const msgId = (thread: string, id: string) => `MSG#${thread}#${id}`;

/** Calls `f` on every string at the paths of `spec` in `root` (in place), with its AAD label. */
function each(root: unknown, spec: Spec, f: (s: string, label: string) => string): void {
  for (const entry of spec) {
    const eq = entry.indexOf('='), path = eq < 0 ? entry : entry.slice(0, eq), label = eq < 0 ? entry : entry.slice(eq + 1);
    const segs = path.split('.');
    const go = (o: any, i: number) => {
      if (o === null || typeof o !== 'object') return;
      const keys = segs[i] === '*' ? Object.keys(o) : [segs[i]];
      for (const k of keys) {
        if (!Object.hasOwn(o, k)) continue;
        if (i < segs.length - 1) go(o[k], i + 1);
        else if (typeof o[k] === 'string') o[k] = f(o[k], label);
      }
    };
    go(root, 0);
  }
}

const marked = (x: unknown, spec: Spec) => { let n = 0; each(x, spec, s => { if (isSealed(s)) n++; return s }); return n > 0 };
/** Content strings of `x` still in clear (non-empty, not sealed): what the re-encryption of older rows has left to do
 *  (scripts/encrypt-backfill.ts). */
export const clearCount = (x: unknown, spec: Spec) => { let n = 0; each(x, spec, s => { if (s !== '' && !isSealed(s)) n++; return s }); return n };

type SpaceOf = string | null | (() => Promise<string | null>);

export interface EncOpts { log?: (event: string, data: Record<string, unknown>) => void }

/** Seals and opens rows of one space with the Crypt. Exported for the code below the Store that reads sealed rows on
 *  its own (aws.ts search delta). */
export class Sealer {
  private crypt: Crypt; private log: NonNullable<EncOpts['log']>;
  constructor(crypt: Crypt, o: EncOpts = {}) {
    this.crypt = crypt;
    this.log = o.log ?? ((e, d) => console.warn(e, JSON.stringify(d)));
  }
  /** A sealed copy of `x` (never `x` itself: the caller keeps using its object), or `x` unchanged when it cannot be. */
  async seal<T>(space: string | null, ident: string, spec: Spec, x: T): Promise<T> {
    if (!x) return x;
    if (!space) { this.log('crypt_clear', { ident, why: 'no_space' }); return x }
    let key: Buffer;
    try { key = await this.crypt.dataKey(space, true) }
    catch (e) { if (e instanceof NoSpaceError) { this.log('crypt_clear', { ident, space, why: 'no_space_record' }); return x } throw e }
    const y = structuredClone(x);
    each(y, spec, (s, label) => s === '' ? s : ENC + sealWith(key, space, ident, label, s));
    return y;
  }
  /** Re-encryption of a row written before (scripts/encrypt-backfill.ts only): a copy of `x` with its clear strings
   *  sealed, the sealed ones kept. Never on a write path: a typed string that starts with ENC would stay as it is. */
  async sealClear<T>(space: string, ident: string, spec: Spec, x: T): Promise<T> {
    const key = await this.crypt.dataKey(space, true);
    const y = structuredClone(x);
    each(y, spec, (s, label) => s === '' || isSealed(s) ? s : ENC + sealWith(key, space, ident, label, s));
    return y;
  }
  /** `x` with its sealed strings opened (a copy), or `x` itself when none is sealed (no key fetched, no space looked
   *  up). Throws when a sealed string does not open: never hands out a tampered or misplaced value. */
  async open<T>(space: SpaceOf, ident: string, spec: Spec, x: T): Promise<T> {
    if (!x || !marked(x, spec)) return x;
    const sp = typeof space === 'function' ? await space() : space;
    if (!sp) throw new Error(`crypt: no space to open ${ident}`);
    const key = await this.crypt.dataKey(sp, false);
    const y = structuredClone(x);
    each(y, spec, (s, label) => {
      if (!isSealed(s)) return s;
      try { return openWith(key, sp, ident, label, s.slice(ENC.length)) }
      catch { throw new Error(`crypt: cannot open ${ident} ${label}`) }
    });
    return y;
  }
  /** A message row as the search reads it (id, thread, text...): its text opened. */
  openMessage<T extends { id: string; thread: string; text?: string }>(space: string, m: T): Promise<T> {
    return this.open(space, msgId(m.thread, m.id), ['text'], m);
  }
}

export function encryptedStore(inner: Store, crypt: Crypt, o: EncOpts = {}): Store {
  const z = new Sealer(crypt, o);
  // thread -> space (messages and summaries carry only their thread). Bounded, most recent last.
  const spaces = new Map<string, string>();
  const remember = (t: { id: string; space?: string } | null | undefined) => {
    if (!t?.space) return;
    spaces.delete(t.id); spaces.set(t.id, t.space);
    if (spaces.size > 5000) spaces.delete(spaces.keys().next().value!);
  };
  const spaceOf = async (thread: string): Promise<string | null> => {
    const hit = spaces.get(thread);
    if (hit) return hit;
    const t = await inner.getThread(thread);
    remember(t);
    return t?.space ?? null;
  };
  const openThread = <T extends { id: string; space: string }>(t: T): Promise<T> => { remember(t); return z.open(t.space, `THREAD#${t.id}`, THREAD, t) };
  const openMsg = <T extends { id: string; thread: string }>(m: T, space?: string | null): Promise<T> =>
    z.open(space ?? (() => spaceOf(m.thread)), msgId(m.thread, m.id), MESSAGE, m);
  const all = <T>(xs: T[], f: (x: T) => Promise<T>) => Promise.all(xs.map(f));

  const over: Partial<Store> = {
    async getThread(id) { const t = await inner.getThread(id); return t && openThread(t) },
    async putThread(t, expected) { remember(t); return inner.putThread(await z.seal(t.space, `THREAD#${t.id}`, THREAD, t), expected) },
    async pageThreads(space, limit, after) { const r = await inner.pageThreads(space, limit, after); return { ...r, threads: await all(r.threads, openThread) } },
    async activeThreads(space) { return all(await inner.activeThreads(space), openThread) },
    async threadsByIds(space, ids) { return all(await inner.threadsByIds(space, ids), openThread) },
    async listThreads(space, since) { return all(await inner.listThreads(space, since), openThread) },

    async upsertMessage(m) {
      const sp = await spaceOf(m.thread);
      const r = await inner.upsertMessage(await z.seal(sp, msgId(m.thread, m.id), MESSAGE, m));
      return r && { ...r, message: await openMsg(r.message, sp) };
    },
    async getMessage(thread, id) { const m = await inner.getMessage(thread, id); return m && openMsg(m) },
    async lastMessages(thread, n, before) { return all(await inner.lastMessages(thread, n, before), m => openMsg(m)) },
    async pollWrite(thread, id, w) { const m = await inner.pollWrite(thread, id, w); return m && openMsg(m) },
    async eraseMessage(thread, id, rev, deleted) { const m = await inner.eraseMessage(thread, id, rev, deleted); return m && openMsg(m) },
    async threadActivity(thread) {
      const r = await inner.threadActivity(thread);
      const messages = await all(r.messages, async m => {
        if (!isSealed(m.proposed?.title)) return m;
        const t = await z.open(() => spaceOf(thread), msgId(thread, m.id), ['propose.title'], { propose: { title: m.proposed!.title } });
        return { ...m, proposed: { ...m.proposed!, title: t.propose.title } };
      });
      return { ...r, messages };
    },
    async putEvent(thread, id, ev) {
      const x = 'action' in ev && ev.action ? await z.seal(await spaceOf(thread), `EV#${thread}`, EVENT, ev) : ev;
      return inner.putEvent(thread, id, x);
    },
    async threadDetails(thread) {
      const r = await inner.threadDetails(thread);
      return { ...r, events: await all(r.events, ev => z.open(() => spaceOf(thread), `EV#${thread}`, EVENT, ev)) };
    },
    async searchCorpus(spaceIds) {
      const r = await inner.searchCorpus(spaceIds);
      const threads = await all(r.threads, openThread);
      const messages = await all(r.messages, async m => {
        if (!isSealed(m.text)) return m;
        const { folded: _, ...rest } = await z.open(() => spaceOf(m.thread), msgId(m.thread, m.id), ['text'], m);
        return rest; // `folded` was made from the sealed text: the router folds the opened one
      });
      return { threads, messages };
    },

    async getSummary(thread) { const s = await inner.getSummary(thread); return s && z.open(() => spaceOf(thread), `SUMMARY#${thread}`, SUMMARY, s) },
    async putSummary(s) { return inner.putSummary(await z.seal(await spaceOf(s.thread), `SUMMARY#${s.thread}`, SUMMARY, s)) },

    async listMemory(space) { return all(await inner.listMemory(space), e => z.open(space, `MEMORY#${e.id}`, MEMORY, e)) },
    async getMemory(space, id) { const e = await inner.getMemory(space, id); return e && z.open(space, `MEMORY#${id}`, MEMORY, e) },
    async putMemory(e, expected) { return inner.putMemory(await z.seal(e.space, `MEMORY#${e.id}`, MEMORY, e), expected) },

    async listItems(space: string, kind: string) {
      const xs = await inner.listItems<any>(space, kind), spec = ITEMS[kind];
      return spec ? all(xs, x => z.open(space, `${kind}#${x.id}`, spec, x)) : xs;
    },
    async getItem(space: string, kind: string, id: string) {
      const x = await inner.getItem<any>(space, kind, id), spec = ITEMS[kind];
      return spec && x ? z.open(space, `${kind}#${id}`, spec, x) : x;
    },
    async putItem(space, kind, x, expected) {
      const spec = ITEMS[kind];
      return inner.putItem(space, kind, spec ? await z.seal(space, `${kind}#${x.id}`, spec, x) : x, expected);
    },

    async listExchanges(space) { return all(await inner.listExchanges(space), x => z.open(space, `EXCH#${x.id}`, EXCHANGE, x)) },
    async getExchange(space, id) { const x = await inner.getExchange(space, id); return x && z.open(space, `EXCH#${id}`, EXCHANGE, x) },
    async putExchange(x, expected) { return inner.putExchange(await z.seal(x.space, `EXCH#${x.id}`, EXCHANGE, x), expected) },
    async listExchangeMails(space, exchange) { return all(await inner.listExchangeMails(space, exchange), m => z.open(space, `MAIL#${m.id}`, MAIL, m)) },
    async putExchangeMail(m) { return inner.putExchangeMail(await z.seal(m.space, `MAIL#${m.id}`, MAIL, m)) },
    async listCorrespondents(space) { return all(await inner.listCorrespondents(space), c => z.open(space, `CORR#${c.id}`, CORRESPONDENT, c)) },
    async putCorrespondent(c, expected) { return inner.putCorrespondent(await z.seal(c.space, `CORR#${c.id}`, CORRESPONDENT, c), expected) },
  };

  return new Proxy(inner, {
    get(target, prop, recv) {
      if (Object.hasOwn(over, prop)) return (over as any)[prop];
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
