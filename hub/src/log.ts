// Hub log lines an agent may read back (`logs_read`, hub/src/logsread.ts): one JSON object per line, `ev` (the event
// name) first, `space` = the space it concerns, set by the hub from what it is handling, never from a frame field it
// has not checked. A line without `space` (a poll over several spaces, an error before the space is known) is never
// given to an agent: the operator reads it in CloudWatch. The older `console.log('ev', JSON.stringify({…}))` lines stay as they
// are and are never read back (their `space` may be a refused frame's).
export type LogFields = { space?: string } & Record<string, unknown>;

/** One JSON line on stdout (INFO) or stderr (`error`: ERROR in CloudWatch). `ev` wins over a field named `ev`. */
export function log(ev: string, fields: LogFields = {}, level: 'info' | 'error' = 'info'): void {
  const line = JSON.stringify(Object.assign({ ev }, fields, { ev }));
  if (level === 'error') console.error(line); else console.log(line);
}

export const logError = (ev: string, fields: LogFields = {}): void => log(ev, fields, 'error');

/** An error as a log field: its message, cut (never a stack: paths and frames say nothing to an agent). */
export const errOf = (e: unknown, max = 200): string => String((e as Error)?.message ?? e ?? '').slice(0, max);
