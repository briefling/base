// Pilot requests for the platform admin (plan « Plateforme publique » step 2): the sign-ups of the public form
// (hub/src/pilot.ts) listed in the app, and « Accept » = the account is created (Cognito invitation mail) or found by
// its e-mail, then validated (hub/src/accounts.ts), so it may create its own spaces. Global admins only: the list holds
// names and e-mail addresses. Never a space's content. A module without on/off, plugged in through hub/src/modules.ts.
import type { HubFrame, PilotRequest, Principal } from '../../protocol/frames.ts';
import { setValidated } from './accounts.ts';
import type { PilotItem } from './pilot.ts';
import { need, str, type Deps } from './router.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;

/** What the admin sees of a sign-up: its fields, never the rate-limit keys nor the TTL. */
export const pilotView = (p: PilotItem): PilotRequest => ({ id: p.id, at: p.at, status: p.status, name: p.name, email: p.email, company: p.company,
  role: p.role, teamSize: p.teamSize, agents: [...p.agents], ...(p.linkedin ? { linkedin: p.linkedin } : {}), ...(p.lang ? { lang: p.lang } : {}),
  ...(p.account ? { account: p.account } : {}), ...(p.acceptedAt ? { acceptedAt: p.acceptedAt } : {}) });

async function list(deps: Deps): Promise<PilotRequest[]> {
  // Rejected ones stay out (purged by the TTL); the newest first.
  return (await deps.store.listPilots()).filter(p => p.status !== 'rejected').map(pilotView).sort((a, b) => b.at - a.at);
}

/** « Accept »: the account (invited when none has this e-mail), validated, then the request marked accepted. Each step
 *  is idempotent: a second click finds the account and validates it again, no second mail. */
async function accept(deps: Deps, who: Principal, pid: string): Promise<'invited' | 'existing'> {
  const p = (await deps.store.listPilots()).find(x => x.id === pid);
  need(!!p && p.status !== 'rejected', 'not_found');
  need(!!deps.users, 'invites_off');
  const found = await deps.users!.findByEmail(p!.email);
  const { id: account, created } = found[0] ? { id: found[0], created: false } : await deps.users!.invite(p!.email);
  await setValidated(deps, account, true);
  need(await deps.store.setPilotAccepted(pid, account, deps.now()), 'not_found');
  console.log('pilot_accepted', JSON.stringify({ id: pid, by: who.id, account, created })); // never the name nor the e-mail
  return created ? 'invited' : 'existing';
}

export const pilotAdmin: HubModule = {
  prefix: 'pilots',
  async human(deps: Deps, who: Principal, f: any, reply: Reply) {
    need(str(f.client_id, 64));
    need(await deps.store.isAdmin(who.id), 'forbidden');
    if (f.type === 'pilots.list') return void await reply({ v: 2, type: 'pilots', client_id: f.client_id, list: await list(deps) });
    if (f.type === 'pilots.accept') {
      need(typeof f.id === 'string' && /^[0-9TZ]{8,24}-[0-9a-f]{8}$/.test(f.id), 'bad_frame'); // pilotId (hub/src/pilot.ts)
      const result = await accept(deps, who, f.id);
      return void await reply({ v: 2, type: 'pilots', client_id: f.client_id, list: await list(deps), accepted: { id: f.id, result } });
    }
    need(false, 'unknown_type');
  },
};
