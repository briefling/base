// Platform console (plan « Plateforme publique » step 5): what a global admin keeps over the spaces they are not a
// member of, and over the accounts. Accounts (validated, quota, how many spaces they own and belong to), spaces (name,
// owner, how many members and agents, archived, the GitHub orgs validated for their admins), nothing else: no
// description, no conversation; its members as account ids only (to pick a new owner). Read only, its agents: an
// account's sheet lists the agents it owns (release, status, spaces), a space's sheet its agents with
// their function and identity card, the one text of a space the platform admin reads. An account shows
// its e-mail (the platform admin must recognise who is behind a name), a space never. Every content path elsewhere
// (canAdmin, admin(), routines, My agents…) treats a global admin who is not a member like anyone (router.ts canAdmin).
// Global admins only, re-read on every frame. A module without on/off, plugged in through hub/src/modules.ts.
import { GH_LOGIN_RE, MAX_REPO_ORGS, RESERVED_SPACES, SPACE_ID_RE, type HubFrame, type PlatformAccount, type PlatformAgent, type PlatformSpace, type PlatformSpaceAgent, type Principal } from '../../protocol/frames.ts';
import { cardsOf } from './agentcard.ts';
import type { LastSeen } from '../../protocol/presence.ts';
import { quotaIn, setOwner, setValidated } from './accounts.ts';
import { afterSpaceChange, agentsOf, directory, inviteState, need, str, type Deps, type Instance, type Space } from './router.ts';
import { startFirstSteps } from './firststeps.ts';
import type { HubModule } from './modules.ts';

type Reply = (f: HubFrame) => Promise<boolean>;
const USER_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.@-]{0,127}$/; // a Cognito sub, or a self-hosted account id

/** A space as the console shows it: identity, sizes and member ids only (never `about`, names, roles, agents, repos). */
export const platformSpace = (s: Space, who: string): PlatformSpace => ({ id: s.id, name: s.name ?? s.id, ...(s.owner ? { owner: s.owner } : {}),
  members: s.members.length, agents: agentsOf(s).length, ...(s.archived ? { archived: true as const } : {}), repoOrgs: s.repoOrgs ?? [],
  version: s.version ?? 0, member: s.members.includes(who), people: [...s.members].sort() });

/** Every account the hub knows: the members of a space and the accounts of accepted pilot requests. */
async function view(deps: Deps, who: string): Promise<{ accounts: PlatformAccount[]; spaces: PlatformSpace[] }> {
  const d = await directory(deps);
  const names = new Map(d.people);
  const pilots = await deps.store.listPilots();
  for (const p of pilots) if (p.account && !names.has(p.account)) names.set(p.account, p.name);
  const [pending, emails] = await Promise.all([deps.users?.pending() ?? new Map<string, number>(), deps.users?.emails?.() ?? new Map<string, string>()]);
  for (const p of pilots) if (p.account && !emails.has(p.account)) emails.set(p.account, p.email); // no account directory: the address they signed up with
  const accounts = await Promise.all([...names].map(async ([id, name]): Promise<PlatformAccount> => {
    const p = await deps.store.getProfile(id);
    return { id, name, ...(emails.has(id) ? { email: emails.get(id)! } : {}), validated: !!p?.validated, ...(p?.quota?.spaces !== undefined ? { quota: { spaces: p.quota.spaces } } : {}), owned: p?.owned ?? 0,
      spaces: d.spaces.filter(s => s.members.includes(id)).length, ...(pending.has(id) ? { invite: inviteState(deps, pending.get(id)!) } : {}) };
  }));
  return { accounts: accounts.sort((a, b) => a.name.localeCompare(b.name)), spaces: d.spaces.map(s => platformSpace(s, who)).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The instances subscribed right now: a live subscription in one of their spaces (what presence reads). Not
 *  `connectedAt`, which is their FIRST subscribe ever and never cleared: an agent offline for days looked online. */
export async function liveInstances(deps: Pick<Deps, 'store'>, instances: Instance[]): Promise<Set<string>> {
  const spaces = [...new Set(instances.flatMap(i => i.spaces))];
  const subs = (await Promise.all(spaces.map(s => deps.store.listSubs(s)))).flat();
  return new Set(subs.filter(s => s.kind === 'instance').map(s => s.principal));
}

/** What an agent's instances say of it: online = one is subscribed now, since its last subscribe (`plugin.at`); its
 *  release = the live one's, else the last reported. Offline: `seen` = its latest « last seen » among `seen` maps. */
export function agentState(agent: string, instances: Instance[], live: Set<string>, seen: LastSeen[] = []): Pick<PlatformAgent, 'kind' | 'version' | 'since' | 'seen'> {
  const mine = instances.filter(i => i.agents.includes(agent));
  const on = mine.filter(i => live.has(i.id)).sort((a, b) => (b.plugin?.at ?? 0) - (a.plugin?.at ?? 0))[0];
  const p = on?.plugin ?? mine.filter(i => i.plugin).sort((a, b) => b.plugin!.at - a.plugin!.at)[0]?.plugin;
  const last = Math.max(0, ...seen.map(m => m[agent] ?? 0));
  return { ...(p ? { kind: p.kind === 'acp' ? 'acp' as const : 'hermes' as const, version: p.version } : {}),
    ...(on ? (on.plugin?.at ? { since: on.plugin.at } : {}) : last ? { seen: last } : {}) };
}

/** Account sheet: the agents `user` owns, their release, status and spaces (read only). */
async function accountAgents(deps: Deps, user: string): Promise<PlatformAgent[]> {
  const [owned, spaces, instances] = await Promise.all([deps.store.ownedAgents(user), deps.store.listSpaces(), deps.store.listInstances()]);
  const live = await liveInstances(deps, instances);
  return Promise.all(owned.map(async ({ agent }) => {
    const its = spaces.filter(s => agentsOf(s).includes(agent));
    const seen = await Promise.all(its.map(s => deps.store.lastSeen(s.id)));
    return { agent, ...agentState(agent, instances, live, seen),
      spaces: its.map(s => ({ id: s.id, name: s.name ?? s.id, ...(s.archived ? { archived: true as const } : {}) })).sort((a, b) => a.name.localeCompare(b.name)) };
  })).then(l => l.sort((a, b) => a.agent.localeCompare(b.agent)));
}

/** Space sheet: its agents with their function and identity card (the one text of a space shown here), owner. */
async function spaceAgents(deps: Deps, s: Space): Promise<PlatformSpaceAgent[]> {
  const [cards, instances, seen] = await Promise.all([cardsOf(deps, s), deps.store.listInstances(), deps.store.lastSeen(s.id)]);
  const live = await liveInstances(deps, instances);
  return Promise.all(agentsOf(s).map(async (agent): Promise<PlatformSpaceAgent> => {
    const owner = await deps.store.getAgentOwner(agent), card = cards.find(c => c.id === agent)?.text, role = s.agentRoles?.[agent];
    return { agent, ...(role ? { role } : {}), ...(card ? { card } : {}), ...(owner ? { owner } : {}), ...agentState(agent, instances, live, [seen]) };
  }));
}

async function human(deps: Deps, who: Principal, f: any, reply: Reply) {
  need(str(f.client_id, 64));
  need(await deps.store.isAdmin(who.id), 'forbidden');
  const answer = async () => void await reply({ v: 2, type: 'platform', client_id: f.client_id, ...await view(deps, who.id) });
  if (f.type === 'platform.list') return answer();
  if (f.type === 'platform.agents') {
    need(typeof f.user === 'string' && USER_RE.test(f.user), 'bad_frame');
    return void await reply({ v: 2, type: 'platform.agents', client_id: f.client_id, user: f.user, agents: await accountAgents(deps, f.user) });
  }
  if (f.type === 'platform.space') {
    need(typeof f.space === 'string' && SPACE_ID_RE.test(f.space), 'bad_frame');
    const s = await deps.store.getSpace(f.space); need(!!s, 'not_found');
    return void await reply({ v: 2, type: 'platform.space', client_id: f.client_id, space: s!.id, agents: await spaceAgents(deps, s!) });
  }
  if (f.type === 'platform.account') {
    need(typeof f.user === 'string' && USER_RE.test(f.user) && typeof f.validated === 'boolean', 'bad_frame');
    const quota = quotaIn(f.quota); need(quota !== null, 'bad_frame');
    need(!!(await deps.store.getProfile(f.user)) || (await directory(deps)).people.has(f.user), 'not_found'); // no profile for an invented id
    await setValidated(deps, f.user, f.validated, quota!);
    console.log('platform_account', JSON.stringify({ by: who.id, user: f.user, validated: f.validated, quota: quota!.spaces ?? null }));
    return answer();
  }
  if (f.type === 'platform.create') {
    // A space for a validated account (the New space form is the same for everyone, the global admin
    // creates for someone else from here): its owner alone, lead and admin, no agent (they lend theirs), counted in
    // their quota in the same write. The global admin is not a member: they never see its content.
    need(typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && str(f.name, 60) && f.name.trim().length > 0 && typeof f.owner === 'string' && USER_RE.test(f.owner), 'bad_frame');
    need(!RESERVED_SPACES.includes(f.space), 'reserved');
    need(!!(await deps.store.getProfile(f.owner))?.validated, 'not_validated');
    const name = (await directory(deps)).people.get(f.owner) ?? (await deps.store.listPilots()).find(p => p.account === f.owner)?.name ?? f.owner.slice(0, 6);
    const s = { id: f.space, name: f.name.trim(), about: '', members: [f.owner], trusted: [f.owner], admins: [f.owner], owner: f.owner, agents: [], defaultAgent: '',
      names: { [f.owner]: name }, version: 1 } as Space;
    const wrote = await deps.store.createSpace(s);
    need(wrote !== 'quota', 'owner_quota');
    need(wrote === true, 'exists');
    await afterSpaceChange(deps, s, await deps.store.listInstances());
    await startFirstSteps(deps, s.id, f.owner); // their « Premiers pas », like a space they create
    console.log('platform_create', JSON.stringify({ by: who.id, space: s.id, owner: f.owner }));
    return answer();
  }
  need(typeof f.space === 'string' && SPACE_ID_RE.test(f.space) && Number.isSafeInteger(f.version) && f.version >= 0, 'bad_frame');
  const cur = await deps.store.getSpace(f.space); need(!!cur, 'not_found');
  need((cur!.version ?? 0) === f.version, 'stale');
  if (f.type === 'platform.owner') {
    // Ownership moves to a member of the space (setOwner refuses anyone else), the two counters in the same write; the
    // new owner's quota holds, like for a space they create. The space's version is a guard only (owner is not versioned).
    need(typeof f.owner === 'string' && USER_RE.test(f.owner), 'bad_frame');
    if (cur!.owner !== f.owner) {
      const r = await setOwner(deps, cur!.id, f.owner);
      need(r !== 'not_member', 'not_member');
      need(r !== 'quota', 'owner_quota');
      need(r === 'ok', r === 'missing' ? 'not_found' : 'stale');
      const fresh = await deps.store.getSpace(cur!.id);
      if (fresh) await afterSpaceChange(deps, fresh, await deps.store.listInstances()); // its members see the new owner
      console.log('platform_owner', JSON.stringify({ by: who.id, space: cur!.id, from: cur!.owner ?? null, to: f.owner }));
    }
    return answer();
  }
  let next: Space;
  if (f.type === 'platform.repoOrgs') {
    const orgs: unknown = f.repoOrgs;
    need(Array.isArray(orgs) && orgs.length <= MAX_REPO_ORGS && orgs.every(o => typeof o === 'string' && GH_LOGIN_RE.test(o.trim().toLowerCase())), 'bad_frame');
    const repoOrgs = [...new Set((orgs as string[]).map(o => o.trim().toLowerCase()))];
    next = { ...cur!, repoOrgs, version: f.version + 1 };
  } else if (f.type === 'platform.archive') {
    need(typeof f.on === 'boolean', 'bad_frame');
    const { archived: _a, ...rest } = cur!;
    next = { ...rest, ...(f.on ? { archived: { by: who.id, at: deps.now() } } : {}), version: f.version + 1 };
  } else return void need(false, 'unknown_type');
  need(await deps.store.updateSpace(next, f.version), 'stale');
  await afterSpaceChange(deps, next, await deps.store.listInstances()); // its members follow; the admin is not subscribed to it
  console.log('platform_space', JSON.stringify({ by: who.id, space: next.id, type: f.type }));
  return answer();
}

export const platform: HubModule = { prefix: 'platform', human };
