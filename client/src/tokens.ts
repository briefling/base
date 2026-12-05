// Where the Cognito tokens live in the browser. The access token (1 h) stays in sessionStorage: gone with the tab.
// The refresh token goes to localStorage so the session survives the app being killed: iOS kills an installed PWA in
// the background and wipes its sessionStorage, which meant a sign-in at every reopening; desktop keeps the tab alive.
// Security delta: an XSS could already read the refresh token in sessionStorage; what changes is that it outlives the
// tab (shared device), still bounded by its Cognito validity and revoked at logout. DOM-free: client/test/tokens.test.ts.
import type { Tokens } from './login.ts';

export const TK = 'briefling.tokens', RK = 'briefling.refresh';
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const parse = (s: Store, k: string): any => { try { return JSON.parse(s.getItem(k) ?? 'null'); } catch { return null; } };
const put = (s: Store, k: string, v: unknown) => { try { s.setItem(k, JSON.stringify(v)); } catch { /* storage full or off */ } };

export function saveTokens(session: Store, local: Store, t: Tokens) {
  put(session, TK, { access: t.access, exp: t.exp });
  if (t.refresh) put(local, RK, { refresh: t.refresh });
}

/** The tab's tokens, or only the stored refresh token after a restart (`access` empty, `exp` 0: the caller refreshes).
 *  A refresh token still inside the session entry (written before this split) keeps working, and so does one opened
 *  by the former Cognito page (its `hosted` mark is ignored: refreshed and revoked like any other). */
export function readTokens(session: Store, local: Store): Tokens | null {
  const s = parse(session, TK), l = parse(local, RK);
  const r = typeof l?.refresh === 'string' && l.refresh ? l : null;
  if (s && typeof s.access === 'string') {
    const refresh = r?.refresh ?? (typeof s.refresh === 'string' ? s.refresh : undefined);
    return { access: s.access, exp: Number(s.exp) || 0, ...(refresh ? { refresh } : {}) };
  }
  return r ? { access: '', exp: 0, refresh: r.refresh } : null;
}

/** The sign-in address read from the token (Cognito access token `username`, OIDC id_token `email`), shown as my name
 *  while I have no space: the hub keeps names per space, so an account with none has no name yet. Display only, never
 *  trusted (the hub reads the verified token). Null = no claim that looks like an address, or a malformed token. */
export function loginOf(access: string): string | null {
  try {
    const p = JSON.parse(atob((access.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')));
    const v = [p?.email, p?.username].find(x => typeof x === 'string' && x.includes('@'));
    return v ?? null;
  } catch { return null; }
}

/** A name guessed from a sign-in address, to prefill « Your name »: the part before @, cut on . _ - +, each word
 *  capitalised (« ana.lopez@… » -> « Ana Lopez »). '' when nothing usable (the person types it). */
export function nameFromLogin(login: string | null): string {
  const words = (login ?? '').split('@')[0].split(/[._+\-]+/).filter(w => /^[\p{L}\p{N}']+$/u.test(w));
  return words.map(w => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 40);
}

export function clearTokens(session: Store, local: Store) {
  for (const [s, k] of [[session, TK], [local, RK]] as const) try { s.removeItem(k); } catch { /* storage off */ }
}
