// Private conversation (Thread.access): who may see a conversation inside its space. The single guard of the hub:
// every read, list, search, count, push and broadcast of a conversation goes through `visibleTo` (directly or via
// `flowsTo` / `frameGate`). Absent = the whole space (public); present = only these ids, `[]` = nobody, never everyone.
import type { HubFrame, Thread } from '../../protocol/frames.ts';

type Gated = Pick<Thread, 'access'>;

/** `user` (a human or an agent id) may see this conversation. */
export const visibleTo = (t: Gated, user: string): boolean => !t.access || t.access.includes(user);

/**
 * The content of `t` may go into conversation `into` (an agent's context, a lead recalled there…): everyone who reads
 * `into` may read `t`. A public `into` only takes public conversations; a private one, those its readers all see.
 */
export const flowsTo = (t: Gated, into: Gated): boolean => !t.access || (!!into.access && into.access.every(u => visibleTo(t, u)));

/** The conversation a frame is about, if any: its public view (carries `access`) or only its id. */
export function frameThread(f: HubFrame): { id: string; access?: string[]; known: boolean } | null {
  if (f.type !== 'event') return null;
  const d = f.data as any;
  if (f.event === 'thread.upserted') return { id: d.id, ...(d.access ? { access: d.access } : {}), known: true };
  return typeof d?.thread === 'string' ? { id: d.thread, known: false } : null;
}

/**
 * Who may receive `f`: null = every member of the space; a list = only these ids. The conversation is read once
 * (`known` spares that read when the caller holds it). An unknown conversation id goes to everyone, as before.
 */
export async function frameGate(store: { getThread(id: string): Promise<Thread | null> }, f: HubFrame, known?: Pick<Thread, 'id' | 'access'>): Promise<string[] | null> {
  const ref = frameThread(f);
  if (!ref) return null;
  if (ref.known) return ref.access ?? null;
  const t = known?.id === ref.id ? known : await store.getThread(ref.id);
  return t?.access ?? null;
}

/** Ids added by a post in a private conversation: its author's mentions (humans and agents), no duplicate. */
export const withAccess = (access: string[] | undefined, ids: string[]): string[] | undefined =>
  access ? [...new Set([...access, ...ids])] : undefined;
