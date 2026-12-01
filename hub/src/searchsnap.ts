// Search (⌘K) corpus of a space on the AWS store: a snapshot on S3 plus the delta since its cutoff, read from the GSI
// `bySpace` (space, wt). `wt` = last write time of a message (creation, edit, erasure); a hard-deleted message leaves a
// tombstone (`gone`) in the same index. No schedule (no cron): the first search of a space after
// midnight UTC folds into its snapshot everything written up to that midnight and writes it, once a day at most,
// never for a space nobody searches or that did not change. Pure helpers here; DynamoDB/S3 calls in aws.ts. SQLite
// reads its table directly and needs none of this.
import type { SearchMessage } from './router.ts';
import { fold } from '../../protocol/search.ts';
import { openBytesWith, sealBytesWith, type Crypt } from './crypt.ts';

export const SEARCH_BY_SPACE = 'bySpace'; // GSI name, also in infra/app.ts
/** The cutoff sits this far before the snapshot's midnight: a write whose clock lagged is read again (deduped by key). */
export const SNAPSHOT_OVERLAP_MS = 5 * 60_000;
/** Tombstones of hard-deleted messages live this long: any snapshot older than that is rebuilt from scratch. */
export const TOMBSTONE_TTL_S = 30 * 86_400;
export const snapshotKey = (space: string) => `s/${space}.json.gz`;

// With the platform key (aws.ts `crypt`), the snapshot (clear texts of the space and their folded form) is sealed in ONE
// block with the space's data key: SNAP_MAGIC | AES-256-GCM(gzip), AAD = (space, SEARCHSNAP, its S3 key). A snapshot
// without the magic (written before) is read as it is; the next nightly write seals it.
export const SNAP_MAGIC = Buffer.from('BFENC1\n');
type Keys = Pick<Crypt, 'dataKey'> | null;
export async function sealSnapshot(crypt: Keys, space: string, gz: Buffer): Promise<Buffer> {
  if (!crypt) return gz;
  return Buffer.concat([SNAP_MAGIC, sealBytesWith(await crypt.dataKey(space, true), space, 'SEARCHSNAP', snapshotKey(space), gz)]);
}
export async function openSnapshot(crypt: Keys, space: string, b: Buffer): Promise<Buffer> {
  if (!b.subarray(0, SNAP_MAGIC.length).equals(SNAP_MAGIC)) return b;
  if (!crypt) throw new Error(`search snapshot of ${space} is sealed and this process has no KMS_KEY`);
  return openBytesWith(await crypt.dataKey(space, false), space, 'SEARCHSNAP', snapshotKey(space), b.subarray(SNAP_MAGIC.length));
}

export interface Snapshot { v: 1; space: string; cutoff: number; messages: SearchMessage[] }
/** A row of the delta: a message as stored (its last write) or the tombstone of a deleted one. */
export type DeltaRow = SearchMessage & { wt: number; gone?: boolean };

/** Only what search reads, as stored (a delta row also carries `wt` and `gone`; `folded` is added for the snapshot only). */
export function searchFields(r: SearchMessage): SearchMessage {
  const m: SearchMessage = { id: r.id, thread: r.thread, author: r.author, type: r.type, text: typeof r.text === 'string' ? r.text : '', at: r.at };
  if (Array.isArray(r.files) && r.files.length) m.files = r.files;
  return m;
}

/** The message with its folded text (the router then skips folding it, most of a search's CPU on a big space). */
export const withFolded = (m: SearchMessage): SearchMessage => typeof m.folded === 'string' ? m : { ...m, folded: fold(m.text ?? '') };

/** A message's identity: its id within its thread (a few old rows share an id across threads, e.g. `__no_edit__`). */
const key = (m: { thread: string; id: string }) => `${m.thread}|${m.id}`;

/** `base` with the delta applied, by message: the latest write wins, a tombstone removes. Order of the result: by key. */
export function mergeDelta(base: Iterable<SearchMessage>, delta: DeltaRow[]): SearchMessage[] {
  const byKey = new Map<string, SearchMessage>();
  for (const m of base) byKey.set(key(m), m);
  for (const d of [...delta].sort((a, b) => a.wt - b.wt)) {
    if (d.gone) byKey.delete(key(d));
    else byKey.set(key(d), searchFields(d));
  }
  return [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, m]) => m);
}

/** Last midnight UTC before `now`, epoch ms. */
export const lastMidnight = (now: number) => now - (now % 86_400_000);

/**
 * Whether the snapshot is due: its cutoff predates last midnight. Then `nextSnapshot` folds the delta rows written up
 * to that midnight; null when none (nothing changed: no write, the snapshot stays as it is).
 */
export const snapshotDue = (s: Snapshot | null, midnight: number) => !s || s.cutoff < midnight - SNAPSHOT_OVERLAP_MS;

/**
 * The snapshot as of `midnight`: `prev` + the delta rows written up to it; messages of threads no longer indexed
 * (`live`) and empty ones dropped. Null when nothing changed since `prev` (no S3 write for an idle space).
 */
export function nextSnapshot(space: string, prev: Snapshot | null, delta: DeltaRow[], live: Set<string>, midnight: number): Snapshot | null {
  const upTo = delta.filter(d => d.wt <= midnight);
  if (prev && !upTo.length) return null;
  const merged = mergeDelta(prev?.messages ?? [], upTo).filter(m => live.has(m.thread) && (m.text !== '' || m.files?.length));
  if (prev && sameMessages(prev.messages, merged)) return null; // the overlap re-read rows already in it
  return { v: 1, space, cutoff: midnight - SNAPSHOT_OVERLAP_MS, messages: merged.map(withFolded) };
}
const sameMessages = (a: SearchMessage[], b: SearchMessage[]) => {
  if (a.length !== b.length) return false;
  const byKey = new Map(a.map(m => [key(m), JSON.stringify(searchFields(m))]));
  return b.every(m => byKey.get(key(m)) === JSON.stringify(searchFields(m)));
};

/** Whether a stored snapshot can be resumed from: its tombstones must still be in the index. */
export const resumable = (s: Snapshot | null, now: number): s is Snapshot =>
  !!s && s.v === 1 && Number.isFinite(s.cutoff) && Array.isArray(s.messages) && now - s.cutoff < (TOMBSTONE_TTL_S - 86_400) * 1000;
