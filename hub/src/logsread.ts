// `logs_read` (protocol/logs.ts): the space's designated agent reads back the hub's log lines about its space. The
// space is always the conversation's (`cur.space`), never a frame field: an agent reads its own space's logs only.
// CloudWatch gets a pre-filter on the exact `"space":"<id>"` text (a short id such as `vega` never matches `vega2`: the
// closing quote is part of it), then every line is parsed and kept only if it is a JSON object written by the hub's
// `log()` helper whose top-level `space` is exactly that id (a nested `space`, an older `ev {json}` line, a START/END
// line are all dropped). One audit line per read (who, window, how many lines), never their content. Plugged in
// through hub/src/modules.ts, no on/off: the gate is the space's `logsAgent`.
import { LOG_EV_RE, LOGS_AGO_MAX, LOGS_LINE_MAX, LOGS_MAX_BYTES, LOGS_MAX_LINES, LOGS_MINUTES_DEFAULT, LOGS_MINUTES_MAX, logsAgentOf, type LogLine } from '../../protocol/logs.ts';
import { need, readableSpace, str, type Deps } from './router.ts';
import { log } from './log.ts';
import type { HubModule } from './modules.ts';

/** One raw CloudWatch event: the Lambda it comes from (`message`…), its timestamp (ms), its message as written. */
export interface RawLogEvent { fn: string; at: number; message: string }
/** What the hub's log reader gives back (hub/src/aws.ts): the events of every log group, `more` = some group had more
 *  than it read, `failed` = groups it could not read. */
export interface LogsAnswer { events: RawLogEvent[]; more: boolean; failed: string[] }
export type ReadLogs = (q: { start: number; end: number; pattern: string }) => Promise<LogsAnswer>;

const LEVELS = new Set(['INFO', 'WARN', 'ERROR']);
const MINUTE = 60_000;

/** CloudWatch filter pattern: the space's exact field, and the event's if asked (terms in quotes are ANDed).
 *  Ids (ID_RE) and event names (LOG_EV_RE) hold no quote nor backslash. */
export const logsPattern = (space: string, ev?: string) => `"\\"space\\":\\"${space}\\""` + (ev ? ` "\\"ev\\":\\"${ev}\\""` : '');

/**
 * A raw Lambda line (text format: `<time>\t<request id>\t<LEVEL>\t<message>`) as the agent reads it, or null when it is
 * not a `log()` line of exactly this space. JSON.stringify escapes tabs and newlines, so a helper line is one field.
 */
export function logLine(e: RawLogEvent, space: string): LogLine | null {
  const parts = e.message.replace(/\n+$/, '').split('\t');
  if (parts.length !== 4 || !LEVELS.has(parts[2]) || !parts[3].startsWith('{')) return null;
  let data: unknown;
  try { data = JSON.parse(parts[3]) } catch { return null }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  if (o.space !== space || typeof o.ev !== 'string') return null;
  const out: LogLine = { at: e.at, fn: e.fn, level: parts[2] as LogLine['level'], data: o };
  return Buffer.byteLength(parts[3]) > LOGS_LINE_MAX ? { ...out, data: { ev: o.ev, space }, cut: true } : out;
}

/** The newest lines within LOGS_MAX_LINES and LOGS_MAX_BYTES, oldest first; `dropped` = older ones left out. */
export function newest(lines: LogLine[]): { lines: LogLine[]; dropped: boolean } {
  const all = [...lines].sort((a, b) => a.at - b.at);
  let out = all.slice(-LOGS_MAX_LINES), bytes = Buffer.byteLength(JSON.stringify(out));
  while (out.length && bytes > LOGS_MAX_BYTES) { bytes -= Buffer.byteLength(JSON.stringify(out[0])) + 1; out = out.slice(1); }
  return { lines: out, dropped: out.length < all.length };
}

const whole = (x: unknown, min: number, max: number) => Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= max;

export const logsread: HubModule = {
  prefix: [],
  human: async () => { need(false, 'unknown_type') },
  agent: {
    /** The conversation's space only, during a turn a trusted human started (readableSpace), by its designated agent. */
    'logs.read': async (deps, cur, as, f, reply, inst) => {
      need(str(f.client_id, 64) && (f.minutes === undefined || whole(f.minutes, 1, LOGS_MINUTES_MAX)) && (f.ago === undefined || whole(f.ago, 0, LOGS_AGO_MAX))
        && (f.ev === undefined || (typeof f.ev === 'string' && LOG_EV_RE.test(f.ev))) && (f.level === undefined || f.level === 'error'), 'bad_frame');
      const space = await readableSpace(deps, inst, cur, as, undefined);
      need(logsAgentOf(space) === as, 'not_logs_agent');
      need(!!deps.readLogs, 'logs_off');
      const minutes: number = f.minutes ?? LOGS_MINUTES_DEFAULT, ago: number = f.ago ?? 0;
      const end = deps.now() - ago * MINUTE, start = end - minutes * MINUTE;
      const got = await deps.readLogs!({ start, end, pattern: logsPattern(space.id, f.ev) });
      const kept = got.events.map(e => logLine(e, space.id)).filter((x): x is LogLine => !!x && (f.level !== 'error' || x.level === 'ERROR'));
      const { lines, dropped } = newest(kept);
      const more = got.more || dropped;
      log('logs_read', { space: space.id, thread: cur.id, agent: as, minutes, ago, ...(f.ev ? { filter: f.ev } : {}), lines: lines.length, more, ...(got.failed.length ? { failed: got.failed } : {}) });
      await reply({ v: 2, type: 'logs.result', client_id: f.client_id, space: space.id, from: start, to: end, lines, more, ...(got.failed.length ? { failed: got.failed } : {}) });
    },
  },
};
