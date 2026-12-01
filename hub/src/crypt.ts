// Envelope encryption of a space's content (plan « Chiffrement du nouveau contenu par space »).
// One random 32-byte data key per space seals content with AES-256-GCM (node:crypto). That data key is stored WRAPPED
// by the platform master key in the space record (`SPACE#<s>/META`, attribute `dek`, never part of `Space`): one KMS key
// for the whole platform on AWS (one CloudTrail line per unwrap, encryption context = the space), a local key file for
// a self-hosted server. The AAD binds each sealed value to its space and its row (pk/sk): a value copied to another row
// or another space does not open. Only content is sealed: ids, keys and dates stay clear so the table stays queryable.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Store } from './router.ts';

/** Master key: makes a new data key for a space and unwraps a stored one. */
export interface MasterKey {
  /** A fresh data key: the plain 32 bytes (memory only) and its wrapped form (stored). */
  generate(space: string): Promise<{ plain: Buffer; wrapped: string }>;
  unwrap(space: string, wrapped: string): Promise<Buffer>;
}

/** Where the wrapped data keys live: the space record, through the Store. */
export type KeyStore = Pick<Store, 'getSpaceKey' | 'putSpaceKey'>;

const VERSION = 1, IV = 12, TAG = 16;
/** Bytes `sealBytesWith` adds to what it seals (version, iv, tag). */
export const SEALED_OVERHEAD = 1 + IV + TAG;
// JSON, not a joined string: ("a\0b", "c") and ("a", "b\0c") must give two different AADs.
const aad = (space: string, pk: string, sk: string) => Buffer.from(JSON.stringify([space, pk, sk]), 'utf8');

/** AES-256-GCM on bytes: version byte | iv | ciphertext | tag. A fresh random iv per call. */
export function sealBytesWith(key: Buffer, space: string, pk: string, sk: string, plain: Buffer): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(space, pk, sk));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, body, c.getAuthTag()]);
}

/** Opens what `sealBytesWith` made with the same key and the same space/pk/sk; throws otherwise (GCM tag check). */
export function openBytesWith(key: Buffer, space: string, pk: string, sk: string, b: Buffer): Buffer {
  if (b.length < 1 + IV + TAG || b[0] !== VERSION) throw new Error('crypt: bad sealed value');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 1 + IV));
  d.setAAD(aad(space, pk, sk));
  d.setAuthTag(b.subarray(b.length - TAG));
  return Buffer.concat([d.update(b.subarray(1 + IV, b.length - TAG)), d.final()]);
}

/** The same on a string, base64. */
export const sealWith = (key: Buffer, space: string, pk: string, sk: string, plain: string): string =>
  sealBytesWith(key, space, pk, sk, Buffer.from(plain, 'utf8')).toString('base64');
export const openWith = (key: Buffer, space: string, pk: string, sk: string, sealed: string): string =>
  openBytesWith(key, space, pk, sk, Buffer.from(sealed, 'base64')).toString('utf8');

/** A write to a space that has no record (no `SPACE#<s>/META`): no data key can be stored for it. */
export class NoSpaceError extends Error {}

export interface CryptOpts { ttlMs?: number; max?: number; now?: () => number }

/** Data keys per space: created at the first write, unwrapped on a cache miss, kept a few minutes in memory
 *  (bounded, least recently used out first) so a burst of writes costs one master-key call per space. */
export class Crypt {
  private cache = new Map<string, { key: Buffer; exp: number }>();
  private pending = new Map<string, Promise<Buffer>>();
  private ttl: number; private max: number; private now: () => number;
  private keys: KeyStore; private master: MasterKey;
  constructor(keys: KeyStore, master: MasterKey, o: CryptOpts = {}) {
    this.keys = keys; this.master = master;
    this.ttl = o.ttlMs ?? 5 * 60_000; this.max = o.max ?? 500; this.now = o.now ?? Date.now;
  }

  async seal(space: string, pk: string, sk: string, plain: string): Promise<string> {
    return sealWith(await this.dataKey(space, true), space, pk, sk, plain);
  }
  async open(space: string, pk: string, sk: string, sealed: string): Promise<string> {
    return openWith(await this.dataKey(space, false), space, pk, sk, sealed);
  }
  /** Drops the cached keys (tests; a shredded space key). */
  forget(space?: string) { if (space === undefined) this.cache.clear(); else this.cache.delete(space) }

  /** The space's data key; `create` = make it if the space has none yet (a write). Concurrent calls share one load.
   *  A write to a space without a record throws NoSpaceError. */
  async dataKey(space: string, create: boolean): Promise<Buffer> {
    const hit = this.cache.get(space);
    if (hit && hit.exp > this.now()) { this.cache.delete(space); this.cache.set(space, hit); return hit.key }
    const tag = `${space}\0${create ? 'w' : 'r'}`;
    let p = this.pending.get(tag);
    if (!p) {
      p = this.load(space, create).finally(() => this.pending.delete(tag));
      this.pending.set(tag, p);
    }
    return p;
  }

  private async load(space: string, create: boolean): Promise<Buffer> {
    let wrapped = await this.keys.getSpaceKey(space);
    let key: Buffer | null = null;
    if (!wrapped) {
      if (!create) throw new Error(`crypt: no key for space ${space}`);
      const g = await this.master.generate(space);
      // Conditional write: two hub instances writing the first message of a space at once keep ONE key.
      if (await this.keys.putSpaceKey(space, g.wrapped)) key = g.plain;
      else {
        wrapped = await this.keys.getSpaceKey(space);
        if (!wrapped) throw new NoSpaceError(`crypt: no space ${space}`);
      }
    }
    key ??= await this.master.unwrap(space, wrapped!);
    this.cache.delete(space);
    this.cache.set(space, { key, exp: this.now() + this.ttl });
    while (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value!);
    return key;
  }
}

/** A local master key as written (`master.key`, BRIEFLING_MASTER_KEY, the --master-key file): 32 bytes in standard
 *  base64 (`openssl rand -base64 32`), blanks around ignored. Anything else throws, naming `where`. */
export function parseMasterKey(text: string, where: string): Buffer {
  const t = text.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(t)) throw new Error(`crypt: ${where} is not a 32-byte key in base64 (openssl rand -base64 32)`);
  return Buffer.from(t, 'base64');
}

/** Master key in a local file (self-hosted, SQLite): 32 random bytes, created once, owner-only. */
export function fileMasterKey(path: string): MasterKey {
  let k: Buffer | null = null;
  return localMasterKey(() => {
    if (k) return k;
    try { writeFileSync(path, randomBytes(32).toString('base64') + '\n', { flag: 'wx', mode: 0o600 }) }
    catch (e: any) { if (e?.code !== 'EEXIST') throw e } // created by an earlier start (or a concurrent one): keep it
    return k = parseMasterKey(readFileSync(path, 'utf8'), path);
  });
}

/** A local master key given as its 32 bytes (BRIEFLING_MASTER_KEY, --master-key: kept out of the data folder). Same
 *  wraps as fileMasterKey: a database made with `master.key` opens with that key given this way. */
export function bytesMasterKey(key: Buffer): MasterKey {
  if (key.length !== 32) throw new Error('crypt: the master key is not 32 bytes');
  return localMasterKey(() => key);
}

/** The wrapped data key is itself sealed with AES-256-GCM, AAD = the space, so a wrapped key copied to another space
 *  does not unwrap. */
function localMasterKey(master: () => Buffer): MasterKey {
  return {
    async generate(space) {
      const plain = randomBytes(32);
      return { plain, wrapped: 'file:' + sealWith(master(), space, 'DEK', '', plain.toString('base64')) };
    },
    async unwrap(space, wrapped) {
      if (!wrapped.startsWith('file:')) throw new Error('crypt: key not wrapped by the local master key');
      return Buffer.from(openWith(master(), space, 'DEK', '', wrapped.slice(5)), 'base64');
    },
  };
}

/** The calls of the KMS client this module makes (structural: tests pass a fake, aws.ts the real client). */
export interface KmsLike {
  generateDataKey(i: { KeyId: string; KeySpec: 'AES_256'; EncryptionContext: Record<string, string> }): Promise<{ Plaintext?: Uint8Array; CiphertextBlob?: Uint8Array }>;
  decrypt(i: { KeyId: string; CiphertextBlob: Uint8Array; EncryptionContext: Record<string, string> }): Promise<{ Plaintext?: Uint8Array }>;
}

/** Master key = the platform KMS key. Encryption context { space }: KMS refuses to unwrap a space's key under another
 *  space's name, and each unwrap shows the space in CloudTrail. */
export function kmsMasterKey(kms: KmsLike, keyId: string): MasterKey {
  return {
    async generate(space) {
      const r = await kms.generateDataKey({ KeyId: keyId, KeySpec: 'AES_256', EncryptionContext: { space } });
      if (!r.Plaintext || !r.CiphertextBlob) throw new Error('crypt: empty GenerateDataKey answer');
      return { plain: Buffer.from(r.Plaintext), wrapped: 'kms:' + Buffer.from(r.CiphertextBlob).toString('base64') };
    },
    async unwrap(space, wrapped) {
      if (!wrapped.startsWith('kms:')) throw new Error('crypt: key not wrapped by KMS');
      const r = await kms.decrypt({ KeyId: keyId, CiphertextBlob: Buffer.from(wrapped.slice(4), 'base64'), EncryptionContext: { space } });
      if (!r.Plaintext) throw new Error('crypt: empty Decrypt answer');
      return Buffer.from(r.Plaintext);
    },
  };
}

/** KMS master key from the AWS SDK (the hub Lambda: env KMS_KEY = the key ARN). Loaded lazily: the self-hosted
 *  server never imports the KMS client. */
export async function awsMasterKey(keyId: string): Promise<MasterKey> {
  const { KMSClient, GenerateDataKeyCommand, DecryptCommand } = await import('@aws-sdk/client-kms');
  const c = new KMSClient({});
  return kmsMasterKey({
    generateDataKey: i => c.send(new GenerateDataKeyCommand(i)),
    decrypt: i => c.send(new DecryptCommand(i)),
  }, keyId);
}
