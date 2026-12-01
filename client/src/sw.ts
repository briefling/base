// Service worker (bundled to /sw.js, scope /). Two jobs only:
// 1. App shell, network first: online the app is always the deployed one; offline the shell still opens (then shows
//    « offline »). Never a message, an attachment or anything of another origin (offline reading is out of scope).
// 2. Web Push: shows « Your turn » when no briefling tab is visible and focused (that tab already alerts by itself),
//    a click opens the thread (focuses an open tab, or opens the app); sets the app icon badge from the payload's total.
import { NOTIF_CACHE, NOTIF_CHANNEL, NOTIF_KEY, NOTIF_SHOWN_MAX, SHELL, focusedOn, notificationOf, setBadge, shellKey, shownKey, shownOverflow, type BadgeNav, type NotifTarget, type ShownNotif } from './push.ts';
import { SW_REV, trace, winsInfo } from './notiftrace.ts';

// Minimal service worker types (the project compiles against the DOM lib, not WebWorker).
interface ExtEvent extends Event { waitUntil(p: Promise<unknown>): void }
interface FetchEv extends ExtEvent { request: Request; respondWith(r: Promise<Response>): void }
interface PushEv extends ExtEvent { data: { json(): unknown } | null }
interface ClickEv extends ExtEvent { notification: Notification }
interface WinClient { focused: boolean; visibilityState: string; url: string; focus(): Promise<WinClient>; postMessage(m: unknown): void }
interface Scope {
  location: Location; registration: ServiceWorkerRegistration;
  clients: { matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<WinClient[]>; openWindow(url: string): Promise<unknown>; claim(): Promise<void> };
  skipWaiting(): Promise<void>; addEventListener(type: string, fn: (e: any) => void): void;
}
const sw = self as unknown as Scope;
const CACHE = 'shell-v1';

sw.addEventListener('install', (e: ExtEvent) => {
  // Best effort: a shell file missing at install must not block the worker (push matters more than offline).
  e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(SHELL.map(u => c.add(new Request(u, { cache: 'no-cache' }))))).then(() => sw.skipWaiting()));
});
sw.addEventListener('activate', (e: ExtEvent) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== NOTIF_CACHE).map(k => caches.delete(k)))).then(() => sw.clients.claim())
    .then(() => trace('sw', 'activated', `rev=${SW_REV}`)));
});

// The page asks which revision runs (trace line « push state »): answered on the port it sent.
sw.addEventListener('message', (e: MessageEvent) => { if ((e.data as { type?: unknown } | null)?.type === 'rev' && e.ports[0]) e.ports[0].postMessage(SW_REV); });

sw.addEventListener('fetch', (e: FetchEv) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const key = shellKey(r.url, sw.location.origin, r.mode === 'navigate');
  if (!key) return; // not ours: the browser handles it as if there were no worker
  e.respondWith((async () => {
    try {
      const res = await fetch(r);
      if (res.ok && res.type === 'basic') { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(key, copy))); }
      return res;
    } catch (err) {
      const hit = await caches.match(key);
      if (hit) return hit;
      throw err;
    }
  })());
});

sw.addEventListener('push', (e: PushEv) => {
  e.waitUntil((async () => {
    let data: unknown = null;
    try { data = e.data?.json() ?? null } catch { /* not JSON: not ours */ }
    const n = notificationOf(data);
    if (!n) return;
    // Badge first, even when a tab is focused: that tab skips the notification, not the icon's count.
    if (n.badge !== undefined) await setBadge(navigator as BadgeNav, n.badge);
    const wins = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (focusedOn(wins, n.thread)) { await trace('sw', 'push skipped (open there)', `wins=${winsInfo(wins)}`); return; }
    const noted = await noteShown({ tag: n.tag, title: n.title, space: n.space, thread: n.thread, ...(n.msg ? { msg: n.msg } : {}), ...(n.view ? { view: n.view } : {}), at: Date.now() });
    await trace('sw', 'push shown', `wins=${winsInfo(wins)} noted=${noted ? 1 : 0} url=${n.url}`);
    await sw.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: n.url, thread: n.thread, space: n.space, ...(n.msg ? { msg: n.msg } : {}), ...(n.view ? { view: n.view } : {}) } });
  })());
});

/** Each notification shown, for the page: iOS may bring the app back from a tap without `notificationclick`
 *  (WebKit bug 268797), the page then opens the only one shown while it was away (push.ts missedTap). One new key per
 *  notification (push.ts shownKey), the oldest dropped past NOTIF_SHOWN_MAX. */
async function noteShown(s: ShownNotif): Promise<boolean> {
  try {
    const c = await caches.open(NOTIF_CACHE);
    await c.put(shownKey(s.at!, s.tag), new Response(JSON.stringify(s), { headers: { 'Content-Type': 'application/json' } }));
    const old = shownOverflow((await c.keys()).map(r => r.url), NOTIF_SHOWN_MAX);
    await Promise.all([...old.map(k => c.delete(k)), c.delete('/notif-shown')]); // + the single list of the build before
    return true;
  } catch { return false; /* no Cache API: nothing opened on return, the notification still shows */ }
}

sw.addEventListener('notificationclick', (e: ClickEv) => {
  e.notification.close();
  const d = e.notification.data as { url?: string; thread?: string; space?: string; msg?: string; view?: string } | null;
  const url = d?.url;
  if (!url || !url.startsWith('/#/')) { e.waitUntil(trace('sw', 'click ignored', `rev=${SW_REV} url=${String(url)}`)); return; }
  e.waitUntil((async () => {
    // Noted before the window list: a tap whose matchAll() never answers still shows (iPhone, Nov 21: pushes noted,
    // taps not). Not awaited: the tap's action comes first.
    const tapped = trace('sw', 'click', `rev=${SW_REV} url=${url}`);
    // Always stored first, then the channel pinged (cache + BroadcastChannel skip the client list): iOS may list no
    // window, or a window that never comes back on screen (Nov 22 trace: after an openWindow, two windows, both hidden,
    // the postMessage went to the ghost one and the app stayed on its screen). Only a VISIBLE page reads it (main.ts
    // takeNotifTarget), the first one deletes it, and `at` lets the page skip the same tap coming twice.
    const target: NotifTarget = { space: d!.space ?? '', thread: d!.thread ?? '', ...(d!.msg ? { msg: d!.msg } : {}), ...(d!.view ? { view: d!.view } : {}), at: Date.now() };
    const stored = caches.open(NOTIF_CACHE).then(c => c.put(NOTIF_KEY, new Response(JSON.stringify(target)))).then(() => true, () => false);
    const wins = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => c.focused) ?? wins.find(c => c.visibilityState === 'visible') ?? wins[0];
    const noted = tapped.then(() => trace('sw', 'windows', winsInfo(wins)));
    const ok = await stored;
    await noted;
    try { new BroadcastChannel(NOTIF_CHANNEL).postMessage('notif'); await trace('sw', ok ? 'stored + channel' : 'not stored, channel'); } catch { await trace('sw', ok ? 'stored, no channel' : 'not stored, no channel'); /* start/foreground reads remain */ }
    // Message before focus: a refused focus() must not swallow it.
    if (w) {
      w.postMessage({ type: 'open', ...target });
      await trace('sw', 'postMessage', `to=${wins.indexOf(w)}`);
      const f = await w.focus().then(() => 'ok', (err: unknown) => `refused ${String(err).slice(0, 120)}`);
      await trace('sw', 'focus', f);
      return;
    }
    // No window listed: iOS opens a closed installed app on start_url without the hash (WebKit 259212), and may list
    // no window for an app in the background, then openWindow brings it back without reloading it. The page reads
    // the stored target at start and when it comes back to the foreground.
    // a message link when the push named one: the app jumps to it on load
    const o = await sw.clients.openWindow(url).then(c => (c ? 'client' : 'null'), (err: unknown) => `error ${String(err).slice(0, 120)}`);
    await trace('sw', 'openWindow', o);
  })());
});
