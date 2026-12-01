// Notification tap trace (diagnosis of « the app comes to the front but stays on the previous screen », iPhone, Nov 21):
// the service worker notes the branch it took on a tap (windows listed, postMessage or Cache + BroadcastChannel +
// openWindow), the page notes who read the target (worker message, start, foreground, channel) and where it routed.
// Kept on the device only (the notification cache, which the worker's activate keeps), read in the app from the
// sidebar foot (notiftraceview.ts). No DOM here: the worker bundles this file.
import { NOTIF_CACHE } from './push.ts';

declare const __SW_REV__: string | undefined;
/** Revision of the worker's sources (build define), `dev` when unbundled (tests). */
export const SW_REV = typeof __SW_REV__ === 'string' ? __SW_REV__ : 'dev';

export interface TraceEntry { at: number; src: 'sw' | 'page'; ev: string; info?: string }
// 200: start and every foreground return also note the push state (pushInfo), the taps must not scroll out.
export const TRACE_PREFIX = '/notif-trace/', TRACE_MAX = 200;

/** Push state of this device, one trace token each: permission, browser subscription, whose it is (never the id),
 *  hub answer of the last sync (`unsynced` before one), bell, installed app, worker revision expected and running. */
export interface PushState { perm: string; sub: boolean; owner: string | null; me: string; hub: 'on' | 'off' | 'unsynced'; bell: boolean; app: boolean; rev: string; sw: string }
export function pushInfo(s: PushState): string {
  const owner = s.owner === null ? 'none' : !s.me ? 'set' : s.owner === s.me ? 'me' : 'other';
  return `perm=${s.perm} sub=${s.sub ? 1 : 0} owner=${owner} hub=${s.hub} bell=${s.bell ? 'on' : 'off'} app=${s.app ? 1 : 0} rev=${s.rev} sw=${s.sw}`;
}

/** One window the worker listed, as a short token: index, focused, visibility, route. */
export function winsInfo(wins: readonly { focused: boolean; visibilityState: string; url: string }[]): string {
  return `${wins.length}` + (wins.length ? ' ' + wins.map((w, i) => `[${i} f=${w.focused ? 1 : 0} ${w.visibilityState} ${hashOf(w.url)}]`).join(' ') : '');
}
/** The `#/…` part of a URL (`-` when none), the rest of it never matters here. */
export function hashOf(url: string): string {
  const i = url.indexOf('#');
  return i < 0 || i === url.length - 1 ? '-' : url.slice(i);
}

/** Cache keys of the trace to delete so that `max` remain (the oldest first; keys sort by time). */
export function overflow(keys: readonly string[], max: number): string[] {
  const mine = keys.filter(k => k.includes(TRACE_PREFIX)).sort(byKey);
  return mine.slice(0, Math.max(0, mine.length - max));
}
// Key = <prefix><at, 13 digits>-<seq, 6 digits>-<src>: string order is time order.
const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
let seq = 0;
export const traceKey = (at: number, n: number, src: TraceEntry['src']) => `${TRACE_PREFIX}${String(at).padStart(13, '0')}-${String(n % 1e6).padStart(6, '0')}-${src}`;

/** Entries as text, oldest first, one line each: local time to the ms, source, event, details. */
export function traceText(entries: readonly TraceEntry[]): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return [...entries].sort((a, b) => a.at - b.at).map(e => {
    const d = new Date(e.at);
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)} ${e.src.padEnd(4)} ${e.ev}${e.info ? ' ' + e.info : ''}`;
  }).join('\n');
}

/** Notes one step (never throws, never awaited by a caller that routes: the trace must not change timing much). */
export async function trace(src: TraceEntry['src'], ev: string, info?: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const at = Date.now(), n = seq++; // taken before any await: the order of the calls is the order of the lines
  try {
    const c = await caches.open(NOTIF_CACHE);
    await c.put(traceKey(at, n, src), new Response(JSON.stringify({ at, src, ev, ...(info ? { info: info.slice(0, 400) } : {}) } satisfies TraceEntry)));
    const old = overflow((await c.keys()).map(r => r.url), TRACE_MAX);
    await Promise.all(old.map(k => c.delete(k)));
  } catch { /* no Cache API (private mode): no trace */ }
}
/** The whole trace, oldest first. */
export async function readTrace(): Promise<TraceEntry[]> {
  if (typeof caches === 'undefined') return [];
  try {
    const c = await caches.open(NOTIF_CACHE);
    const keys = (await c.keys()).filter(r => r.url.includes(TRACE_PREFIX)).sort((a, b) => byKey(a.url, b.url));
    const out = await Promise.all(keys.map(async r => (await c.match(r))?.json().catch(() => null) as Promise<TraceEntry | null>));
    return out.filter((e): e is TraceEntry => !!e && typeof e.at === 'number');
  } catch { return []; }
}
export async function clearTrace(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try { const c = await caches.open(NOTIF_CACHE); await Promise.all((await c.keys()).filter(r => r.url.includes(TRACE_PREFIX)).map(r => c.delete(r))); } catch { /* nothing to clear */ }
}
