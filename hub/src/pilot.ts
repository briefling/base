// Pilot program sign-up (public page www.briefling.app/pilot -> POST /api/pilot on the app's CloudFront -> handlers/pilot.ts).
// The hub's only endpoint without auth: the input is untrusted, so every field is bounded here, a sender is rate-limited
// by a hash of its IP, and a sign-up is one stored item and nothing else (no thread, no message, no agent ever woken).
// Read and qualified by hand with scripts/pilots.ts.
import { createHash, randomBytes } from 'node:crypto';

/** One partition for every sign-up: scripts/pilots.ts lists them with one Query (sk = PILOT#<time-sortable id>). */
export const PILOT_PK = 'PILOTS';
export const MAX_BODY = 4096;
/** Sign-ups accepted per hashed IP and per hour. */
export const RATE_PER_HOUR = 5;
/** A rejected sign-up is purged by the table's TTL after this many days. */
export const REJECTED_TTL_DAYS = 30;
export const TEAM_SIZES = ['1-5', '6-20', '21-50', '51-200', '200+'] as const;
export const PILOT_STATUSES = ['to_qualify', 'qualified', 'rejected'] as const;
// accepted: « Accept » in the app (hub/src/pilotadmin.ts), the account invited and validated; never set by the script.
export type PilotStatus = typeof PILOT_STATUSES[number] | 'accepted';

export type PilotInput = { name: string; email: string; company: string; role: string; teamSize: string; agents: string[]; linkedin?: string; lang?: string };
export type PilotItem = PilotInput & { pk: string; sk: string; id: string; at: number; status: PilotStatus; ttl?: number; account?: string; acceptedAt?: number };

/** What the Lambda needs from the table: one conditional counter and one put (fake in hub/test/pilot.test.ts). */
export interface PilotDb {
  /** Adds 1 to the counter at `key` unless it already reached `max`: false when refused. */
  bump(key: { pk: string; sk: string }, max: number, ttl: number): Promise<boolean>;
  put(item: PilotItem): Promise<void>;
}

export type PilotRequest = { method: string; body: string; ip: string; now?: number };
export type PilotReply = { status: number; body: { ok: true } | { error: string } };

const clean = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  // Control characters out (log and terminal safety in scripts/pilots.ts), spaces folded.
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s && s.length <= max ? s : undefined;
};
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const LINKEDIN = /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/[^\s]*$/i;

/** Field checks of a sign-up. Result: the bounded input, or the first refused field's name. */
export function validatePilot(raw: unknown): { input: PilotInput } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'bad_body' };
  const r = raw as Record<string, unknown>;
  const name = clean(r.name, 100); if (!name) return { error: 'name' };
  const email = clean(r.email, 254)?.toLowerCase(); if (!email || !EMAIL.test(email)) return { error: 'email' };
  const company = clean(r.company, 100); if (!company) return { error: 'company' };
  const role = clean(r.role, 100); if (!role) return { error: 'role' };
  const teamSize = clean(r.teamSize, 10); if (!teamSize || !(TEAM_SIZES as readonly string[]).includes(teamSize)) return { error: 'teamSize' };
  if (!Array.isArray(r.agents) || r.agents.length > 10) return { error: 'agents' };
  const agents: string[] = [];
  for (const a of r.agents) { const s = clean(a, 60); if (!s) return { error: 'agents' }; if (!agents.includes(s)) agents.push(s); }
  if (!agents.length) return { error: 'agents' };
  let linkedin: string | undefined;
  if (r.linkedin !== undefined && r.linkedin !== '') { linkedin = clean(r.linkedin, 200); if (!linkedin || !LINKEDIN.test(linkedin)) return { error: 'linkedin' }; }
  if (r.consent !== true) return { error: 'consent' };
  const lang = r.lang === 'fr' ? 'fr' : 'en';
  return { input: { name, email, company, role, teamSize, agents, ...(linkedin ? { linkedin } : {}), lang } };
}

/** Rate-limit key: the IP never stored in clear, hashed with the hour (a stored hash says nothing the next hour). */
export function rateKey(ip: string, now: number): { pk: string; sk: string } {
  const hour = Math.floor(now / 3_600_000);
  return { pk: `PILOTRATE#${createHash('sha256').update(`${hour}|${ip}`).digest('hex').slice(0, 32)}`, sk: `H#${hour}` };
}

/** Time-sortable id: listing by sk gives the sign-ups oldest first. */
export const pilotId = (now: number) => `${new Date(now).toISOString().replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}`;

export async function handlePilot(req: PilotRequest, db: PilotDb): Promise<PilotReply> {
  const now = req.now ?? Date.now();
  if (req.method !== 'POST') return { status: 405, body: { error: 'method' } };
  if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY) return { status: 413, body: { error: 'too_large' } };
  let raw: unknown;
  try { raw = JSON.parse(req.body); } catch { return { status: 400, body: { error: 'bad_body' } }; }
  // Honeypot (a field hidden from humans): a bot that fills it gets the same answer as a person, and nothing is stored.
  const trap = (raw as Record<string, unknown> | null)?.website;
  if (typeof trap === 'string' && trap !== '') { console.log('pilot_trap'); return { status: 200, body: { ok: true } }; }
  const v = validatePilot(raw);
  if ('error' in v) return { status: 400, body: { error: v.error } };
  if (!req.ip) return { status: 400, body: { error: 'no_ip' } };
  if (!await db.bump(rateKey(req.ip, now), RATE_PER_HOUR, Math.floor(now / 1000) + 2 * 3600)) {
    console.log('pilot_rate_limited');
    return { status: 429, body: { error: 'rate_limited' } };
  }
  const id = pilotId(now);
  await db.put({ pk: PILOT_PK, sk: `PILOT#${id}`, id, at: now, status: 'to_qualify', ...v.input });
  console.log('pilot_signup', id); // never the content: names and e-mails stay out of the logs
  return { status: 200, body: { ok: true } };
}
