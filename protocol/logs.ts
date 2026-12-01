// `logs_read` agent tool (hub/src/logsread.ts): the designated agent of a space reads back the hub's log lines about
// that space, to understand what went wrong (a wake that reached nobody, a refused tool, a failed GitLab poll). Off by
// default: a space admin designates ONE agent (Settings › Agents, `Space.logsAgent`, '' or missing = nobody), and the
// plugin only offers the tool when its profile sets `BRIEFLING_LOGS_TOOL=1`. Only the lines the hub wrote through its
// `log()` helper (hub/src/log.ts) with exactly this space in `space` are given; a line without `space` never is.

/** Window of a read: `minutes` long, ending `ago` minutes ago (CloudWatch keeps the hub's logs two weeks). */
export const LOGS_MINUTES_DEFAULT = 60, LOGS_MINUTES_MAX = 1440, LOGS_AGO_MAX = 14 * 1440;
/** At most this many lines (the newest), this many bytes in all, and this many per line (a longer one is cut). The
 *  answer is one WebSocket frame: API Gateway drops the connection over 32 KB, hence 24 KB of lines. */
export const LOGS_MAX_LINES = 200, LOGS_MAX_BYTES = 24_000, LOGS_LINE_MAX = 2000;
/** An event name as the hub writes them (`wake`, `gitlab_poll_failed`). */
export const LOG_EV_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** One line as the agent reads it: when, which Lambda (`message`, `githubpoll`…), its level and its fields. */
export interface LogLine { at: number; fn: string; level: 'INFO' | 'WARN' | 'ERROR'; data: Record<string, unknown>; cut?: true }

/** The agent allowed to read this space's logs, '' = nobody (unset, or no longer an agent of the space). */
export const logsAgentOf = (s: { logsAgent?: string; agents?: string[]; defaultAgent?: string }): string =>
  s.logsAgent && (s.agents ?? (s.defaultAgent ? [s.defaultAgent] : [])).includes(s.logsAgent) ? s.logsAgent : '';
