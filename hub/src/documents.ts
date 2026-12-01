// Agents' documents (protocol/documents.ts): a Markdown or HTML document an agent writes in a conversation, one record
// per document in the generic space items (kind DOC, `SPACE#<s>` / `DOC#<id>`), the text of each version in the files
// store (`f/<space>/doc/<id>/<key>`, a fresh key per version so two racing writes never overwrite each other's text).
// Agent frames, in the conversation of its connection, during its own turn: `doc.write` creates a document (no `doc`)
// or adds a version to one of THIS conversation, then posts or updates its card (`Message.doc`, type 'document');
// `doc.read` gives one version's text (the latest by default) and every version. Human frames, read only (no human edit
// in v1): `doc.get` (a version's text) and `doc.versions`, with the reading rights of the conversation (a member of its
// space, like `history`). Size and format are checked here, never trusted from the plugin. Plugged in through
// hub/src/modules.ts, no on/off.
import type { HubFrame, Message, Principal } from '../../protocol/frames.ts';
import { DOC_MAX_VERSIONS, docFits, docFormat, docSize, docTitle, type DocCard, type DocInfo, type DocVersion } from '../../protocol/documents.ts';
import { Refused, agentsOf, broadcast, id, inTurn, memberSpace, need, str, type Deps, type StoredThread } from './router.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
const KIND = 'DOC';

/** The stored record: the members' view plus, per version, the key of its text, and the card message's id. */
export interface DocRecord extends Omit<DocInfo, 'versions'> { versions: (DocVersion & { key: string })[]; msg: string; version: number }

export const docKey = (space: string, doc: string, key: string) => `f/${space}/doc/${doc}/${key}`;
const info = (r: DocRecord): DocInfo => ({ id: r.id, thread: r.thread, title: r.title, format: r.format, at: r.at, by: r.by,
  versions: r.versions.map(({ key: _k, ...v }) => v) });
const card = (r: DocRecord): DocCard => { const v = r.versions.at(-1)!; return { id: r.id, title: r.title, format: r.format, version: v.n, size: v.size }; };
const cardText = (c: DocCard) => `Document: ${c.title} (v${c.version})`;

/** The document `doc` of conversation `thread` in `space`; not_found otherwise (another conversation's included). */
async function docIn(deps: Deps, space: string, thread: string, doc: unknown): Promise<DocRecord> {
  need(id(doc), 'bad_frame');
  const r = await deps.store.getItem<DocRecord>(space, KIND, doc as string);
  need(!!r && r.thread === thread, 'not_found');
  return r!;
}

/** Version `n` of `r` (the latest without one) and its text. */
async function versionText(deps: Deps, space: string, r: DocRecord, n: unknown): Promise<{ v: DocVersion; text: string }> {
  need(n === undefined || (Number.isSafeInteger(n) && (n as number) > 0), 'bad_frame');
  const v = n === undefined ? r.versions.at(-1) : r.versions.find(x => x.n === n);
  need(!!v, 'not_found');
  const text = await deps.files?.getText?.(docKey(space, r.id, v!.key));
  need(typeof text === 'string', 'not_found');
  const { key: _k, ...pub } = v!;
  return { v: pub, text: text! };
}

/** Posts the document's card (message `r.msg`), or updates it in place for a new version. */
async function showCard(deps: Deps, space: string, r: DocRecord) {
  const c = card(r), by = r.versions.at(-1)!.by;
  const old = await deps.store.getMessage(r.thread, r.msg);
  const next: Message = old ? { ...old, author: { kind: 'agent', id: by }, text: cardText(c), doc: c, rev: (old.rev ?? 0) + 1 }
    : { id: r.msg, thread: r.thread, author: { kind: 'agent', id: by }, type: 'document', text: cardText(c), doc: c, at: deps.now() };
  const res = await deps.store.upsertMessage(next);
  // `old`, not `res.created`: DynamoDB's upsert says created whenever `at` is kept, which an update in place does.
  if (res) await broadcast(deps, space, { v: 2, type: 'event', event: old ? 'message.updated' : 'message.created', data: res.message });
}

/** Agent `doc.write`: a new document, or a new version of one of this conversation (conditional on its version, 3 tries). */
async function write(deps: Deps, cur: StoredThread, as: string, f: any, reply: Reply) {
  need(str(f.client_id, 64) && (f.doc === undefined || id(f.doc)), 'bad_frame');
  need(inTurn(cur, as), 'no_turn');
  const space = await deps.store.getSpace(cur.space); need(!!space && !space.archived && agentsOf(space).includes(as), 'forbidden');
  const format = docFormat(f.format); need(!!format, 'bad_format');
  const title = docTitle(f.title); need(!!title, 'bad_title');
  const size = docSize(f.text); need(size !== null, 'empty');
  need(docFits(f.text, size!), 'too_big');
  need(!!deps.files?.putText && !!deps.files.getText, 'no_storage');
  const fresh = { id: deps.newId(), msg: deps.newId() }; // a new document's ids, kept across the retries
  for (let i = 0; i < 3; i++) {
    const old = f.doc === undefined ? null : await docIn(deps, space!.id, cur.id, f.doc);
    need(!old || old.versions.length < DOC_MAX_VERSIONS, 'too_many_versions');
    const doc = old?.id ?? fresh.id, key = deps.newId(), at = deps.now();
    await deps.files!.putText!(docKey(space!.id, doc, key), f.text);
    const v = { n: (old?.versions.at(-1)?.n ?? 0) + 1, at, by: as, size: size!, title: title!, format: format!, key };
    const next: DocRecord = old ? { ...old, title: title!, format: format!, versions: [...old.versions, v], version: old.version + 1 }
      : { id: doc, thread: cur.id, title: title!, format: format!, at, by: as, versions: [v], msg: fresh.msg, version: 1 };
    if (!(await deps.store.putItem(space!.id, KIND, next, old?.version ?? null))) continue; // its text object stays unread
    await showCard(deps, space!.id, next);
    console.log('doc_write', JSON.stringify({ space: space!.id, thread: cur.id, doc, n: v.n, format, size, by: as }));
    await reply({ v: 2, type: 'doc.result', client_id: f.client_id, thread: cur.id, msg_id: next.msg, doc: info(next) });
    return;
  }
  throw new Refused('stale');
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(str(f.client_id, 64) && str(f.space, 64) && id(f.thread), 'bad_frame');
  need(f.type === 'doc.get' || f.type === 'doc.versions', 'unknown_type');
  const space = await memberSpace(deps, who, f.space);
  const t = await deps.store.getThread(f.thread); need(!!t && t.space === space.id, 'forbidden');
  const r = await docIn(deps, space.id, t!.id, f.doc);
  if (f.type === 'doc.versions') return void await reply({ v: 2, type: 'doc.versions', client_id: f.client_id, doc: info(r) });
  const { v, text } = await versionText(deps, space.id, r, f.version);
  await reply({ v: 2, type: 'doc.text', client_id: f.client_id, doc: info(r), version: v, text });
}

export const documents: HubModule = {
  prefix: 'doc',
  human,
  agent: {
    'doc.write': write,
    /** One version's text (the latest by default) and the list of versions, of a document of this conversation. */
    'doc.read': async (deps, cur, as, f, reply) => {
      need(str(f.client_id, 64), 'bad_frame');
      need(inTurn(cur, as), 'no_turn');
      const space = await deps.store.getSpace(cur.space); need(!!space && !space.archived && agentsOf(space).includes(as), 'forbidden');
      const r = await docIn(deps, space!.id, cur.id, f.doc);
      const { v, text } = await versionText(deps, space!.id, r, f.version);
      await reply({ v: 2, type: 'doc.text', client_id: f.client_id, doc: info(r), version: v, text });
    },
  },
};
