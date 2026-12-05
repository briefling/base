// Agents waking each other: an agent's final message that @mentions another agent of the space
// wakes it, in a Lounge topic or a work thread. A cap per conversation bounds the loop: every agent may be woken this
// way `relayMax` times (Settings › General, 0 = off) since the last human message; past it the hub posts one notice and
// wakes nobody until a human writes again. Counting wakes rather than exchanges keeps a discussion among n agents
// possible. Pure rules here, the hub side in hub/src/relay.ts.

export const RELAY_MAX_DEFAULT = 6;
export const RELAY_MAX_BOUNDS = [0, 20] as const;
export const validRelayMax = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= RELAY_MAX_BOUNDS[0] && (n as number) <= RELAY_MAX_BOUNDS[1];
export const relayMaxOf = (s: { relayMax?: number }): number => validRelayMax(s.relayMax) ? s.relayMax : RELAY_MAX_DEFAULT;

/**
 * A conversation's relay state (hub only, never sent to clients). `since`: id of the last human message it counts from
 * ('' = none yet): a newer human message starts a fresh count, so no write is needed on the human side. `n`: wakes of
 * each agent since then. `seen`: the last message of each agent already relayed (a replayed turn end, or the turn end
 * and the late write of its message, relay it once). `capped`: the limit notice is posted.
 * `woke`: when another agent's mention (or poll) last woke each agent here, kept across counts: such a turn is no human
 * go for an action (hub/src/actions.ts humanGo).
 * `goes`: the human go passed on with that wake (inherited go): the waking agent had a human's go and its mention named
 * actions that need one. Valid for that wake only (`at` = its `woke`), cleared at the end of the woken agent's turn.
 */
export interface RelayState { since: string; n: Record<string, number>; seen: Record<string, string>; capped?: true; woke?: Record<string, number>; goes?: Record<string, RelayGo> }
/**
 * A human go passed on by a mention: `by` gave it to `from`, which named `actions` when it woke the agent at `at`.
 * `live`: the woken turn started (its end then removes the go; an older turn ending before it never does).
 */
export interface RelayGo { by: string; from: string; actions: string[]; at: number; live?: true }

/**
 * Actions named in a mentioning message, among `actions` (the space's actions that need a human go): the exact name,
 * not inside a longer word or name (`stack:prod` never matches `stack:prod-eu`).
 */
export function namedActions(text: string, actions: readonly string[]): string[] {
  const words = new Set(text.split(/[^\w:.-]+/).map(w => w.replace(/[.:-]+$/, '')));
  return actions.filter(a => words.has(a));
}

/** The go passed on to `agent` for `action` by its current wake, if any. */
export function passedGo(relay: RelayState | undefined, agent: string, action: string): RelayGo | null {
  const g = relay?.goes?.[agent];
  return g && g.at === relay?.woke?.[agent] && g.actions.includes(action) ? g : null;
}

/** `relay` without `agent`'s passed go (its woken turn ended). */
export function withoutGo(relay: RelayState, agent: string): RelayState {
  const { [agent]: _, ...goes } = relay.goes ?? {};
  const { goes: __, ...rest } = relay;
  return Object.keys(goes).length ? { ...rest, goes } : rest;
}

export type RelayStep = { wake: string[]; next: RelayState; notice: boolean };

/**
 * Message `msg` of agent `from` mentions `targets` (other agents of the space). Null: already handled, nothing to
 * write. Else who to wake, the next state, and whether to post the limit notice (once per count). One target over the
 * cap wakes nobody: the limit stops the whole relay, not only that agent.
 */
export function relayStep(cur: RelayState | undefined, since: string, from: string, msg: string, targets: string[], max: number): RelayStep | null {
  const base: RelayState = cur && cur.since === since ? cur : { since, n: {}, seen: {} };
  if (base.seen[from] === msg) return null;
  const seen = { ...base.seen, [from]: msg };
  if (max <= 0 || !targets.length) return { wake: [], next: { ...base, seen }, notice: false };
  if (base.capped) return { wake: [], next: { ...base, seen }, notice: false };
  if (targets.some(t => (base.n[t] ?? 0) >= max)) return { wake: [], next: { ...base, seen, capped: true }, notice: true };
  const n = { ...base.n };
  for (const t of targets) n[t] = (n[t] ?? 0) + 1;
  return { wake: targets, next: { ...base, n, seen }, notice: false };
}
