// « Copy link »: a thread link is its route (`#/<space>/<thread>`); a message link adds `/m/<msg>`, and opening it
// jumps to the message like a search result. DOM-free, tested in client/test/link.test.ts.

/** Route of a message: the thread route + `/m/<msg>`. */
export function msgRoute(threadRoute: string, msg: string): string {
  return `${threadRoute}/m/${encodeURIComponent(msg)}`;
}

/** Splits the `/m/<msg>` suffix off a route (it needs a space and a thread before it); any other route comes back
 *  unchanged with no message, so every older link keeps parsing as before. */
export function splitMsg(hash: string): { route: string; msg: string | null } {
  const m = /^(#\/[^/]+\/(?:[^/]+\/)?[^/]+)\/m\/([^/]+)\/?$/.exec(hash);
  if (!m) return { route: hash, msg: null };
  try { return { route: m[1], msg: decodeURIComponent(m[2]) || null }; } catch { return { route: m[1], msg: null }; }
}

/** Absolute URL of a route on the page the app runs from (what gets copied). */
export function linkUrl(loc: { origin: string; pathname: string }, route: string): string {
  return `${loc.origin}${loc.pathname}${route}`;
}

/** Route (`#/…`) of a link to this app (same origin, same page, no query), else null: such a link is followed in
 *  place by the hash router instead of opening a new tab (which reloads the installed app). `/tour`, other paths
 *  and other sites stay external. */
export function internalRoute(href: string, loc: { origin: string; pathname: string } | null): string | null {
  if (!loc) return null;
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  return u.origin === loc.origin && u.pathname === loc.pathname && !u.search && u.hash.startsWith('#/') ? u.hash : null;
}

/** The page's location, null outside a browser (tests). */
export const here = (): { origin: string; pathname: string } | null => (typeof location === 'undefined' ? null : location);
