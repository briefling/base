// People of a space: invitation by e-mail (admin, gate checked by the router's `admin()`; joined at sign-in), each person's own
// profile (display name, function, photo) and the admin's edit of an invitee who never signed in. The router keeps the dispatch and the shared member helpers
// (notifyMembers, settingsOf, directory) that the space settings also use.
import { agentsOf } from './agentowners.ts';
import { isAllName } from '../../protocol/everyone.ts';
import { EMAIL_INVITE_TTL_MS, INVITE_RATE_PER_HOUR, nameKey, normEmail, validAvatar, validName, validRole, type EmailInvite, type HubFrame, type Principal } from '../../protocol/frames.ts';
import { markFirstStep } from './firststeps.ts';
import { adminsOf, canAdmin, directory, inviteState, need, notifyMembers, str, type Deps, type Space } from './router.ts';

/**
 * Invitation by e-mail (admin, checked by the caller). The
 * address never says whether it has an account: whatever the case (an account, none, two sharing it, already a
 * member), the admin gets the same answer, the space's pending invitations. An invitation is a pair of rows
 * (Store.putEmailInvite) consumed once, at the account's next sign-in (`joinInvited`), as a plain member: the members
 * list shows nobody before that, so it cannot tell either. No account yet: Cognito creates it (user name = the
 * address, profile not validated: it joins, it creates no space before the platform admin validates it) and mails it;
 * an account that never signed in gets a new temporary password instead. Rate-limited per admin (resends included).
 */
export async function invite(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64));
  const email = normEmail(f.email);
  need(!!email, 'bad_email');
  need(!!deps.users, 'invites_off');
  const space = await deps.store.getSpace(f.space);
  need(!!space && !space.archived, 'forbidden');
  const answer = async () => reply({ v: 2, type: 'space.invited', client_id: f.client_id, space: space!.id, invites: await invitesView(deps, space!) });
  const open = live(deps, await deps.store.listEmailInvites(space!.id));
  if (f.type === 'space.uninvite') {
    const cur = open.find(i => i.email === email);
    if (cur) await deps.store.takeEmailInvite(space!.id, email!, cur.user);
    return void await answer();
  }
  const now = deps.now(), hour = Math.floor(now / 3_600_000);
  need(await deps.store.bumpRate(`INVITERATE#${who.id}`, `H#${hour}`, INVITE_RATE_PER_HOUR, Math.floor(now / 1000) + 2 * 3600), 'rate_limited');
  const found = await deps.users!.findByEmail(email!);
  if (found.length > 1) console.log('invite_ambiguous'); // two accounts share it: fixed by hand (script), never the address in the logs
  else if (!(found[0] && space!.members.includes(found[0]))) {
    need(space!.members.length + open.filter(i => i.email !== email).length < 50, 'too_many_members'); // same bound as space.save
    const id = found[0] ?? (await deps.users!.invite(email!)).id; // none: Cognito creates it and mails the invitation
    const fresh = !found[0] || (await deps.users!.pending()).has(id);
    if (found[0] && fresh) await deps.users!.resend(id); // never signed in: its temporary password again (7 days)
    await deps.store.putEmailInvite({ space: space!.id, email: email!, user: id, by: who.id, at: now });
    // an account that signed in already learns it on its devices (Web Push); a fresh one by Cognito's mail
    if (!fresh && deps.queuePush) await deps.queuePush({ invite: space!.id, to: id, at: now });
    console.log('invite_sent', JSON.stringify({ space: space!.id }));
    await markFirstStep(deps, space!.id, 'invite'); // the admin's checklist: done once sent
  }
  await answer();
}

const live = <T extends { at: number }>(deps: Deps, xs: T[]) => xs.filter(i => deps.now() - i.at < EMAIL_INVITE_TTL_MS);

/** The space's pending invitations as its admins see them: address, date, inviter's name; never the account. */
export async function invitesView(deps: Deps, space: Space): Promise<EmailInvite[]> {
  return live(deps, await deps.store.listEmailInvites(space.id)).sort((a, b) => b.at - a.at)
    .map(i => ({ space: space.id, email: i.email, at: i.at, by: space.names?.[i.by] ?? '' }));
}

/**
 * At a human's sign-in (subscribe without a list, before its spaces are listed): each pending invitation of theirs is
 * taken once (Store.takeEmailInvite), then they join as a plain member under the name and function they bear in their
 * other spaces (else a name from the address). Dropped without joining: expired, space archived or gone, or its inviter
 * no longer an admin of it. `known` = every space, read by the caller; the joined ones are updated in it.
 */
export async function joinInvited(deps: Deps, who: string, known: Map<string, Space>): Promise<{ space: string; by: string }[]> {
  const mine = await deps.store.emailInvitesOf(who);
  if (!mine.length) return [];
  const out: { space: string; by: string }[] = [];
  const others = [...known.values()].filter(s => s.members.includes(who));
  const name0 = others.map(s => s.names?.[who]).find(x => x), role = others.map(s => s.roles?.[who]).find(x => x);
  for (const i of mine) {
    if (!await deps.store.takeEmailInvite(i.space, i.email, who)) continue; // another tab took it
    const s = known.get(i.space);
    if (!s || s.archived || !live(deps, [i]).length || !(adminsOf(s).includes(i.by) || await canAdmin(deps, i.by, s))) continue;
    const local = i.email.split('@')[0];
    const next = await addMember(deps, s.id, who, name0 ?? (local[0].toUpperCase() + local.slice(1)).slice(0, 40), role);
    if (!next) continue;
    known.set(next.id, next);
    out.push({ space: next.id, by: next.names?.[i.by] ?? '' });
    await notifyMembers(deps, next); // connected members learn the newcomer's name (else « Member 1a2b3c »)
  }
  return out;
}

/** Adds a plain member on the current record (another admin tab may save meanwhile): a few attempts; null = gone or full. */
async function addMember(deps: Deps, sid: string, id: string, name: string, role: string | undefined): Promise<Space | null> {
  for (let i = 0; i < 3; i++) {
    const cur = await deps.store.getSpace(sid);
    if (!cur || cur.archived) return null;
    if (cur.members.includes(id)) return cur;
    if (cur.members.length >= 50) return null;
    const v = cur.version ?? 0;
    const next: Space = { ...cur, members: [...cur.members, id], names: { ...(cur.names ?? {}), [id]: cur.names?.[id] ?? name },
      ...(role ? { roles: { ...(cur.roles ?? {}), [id]: cur.roles?.[id] || role } } : {}), version: v + 1 };
    if (await deps.store.updateSpace(next, v)) return next;
  }
  return null;
}

// ---------------------------------------------------------------- profile
// Each person sets their own display name, written in every space they are a member of (names are per space: the
// admin's Settings and invitations write them too). Safeguard: nobody sharing a space with them, human or agent, may
// already have that name (ignoring case, accents, spaces, dots): otherwise a member could pass for someone else.
// Agents act on trusted ids, never on names: a name is only what humans read.
export async function profile(deps: Deps, who: Principal, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64));
  const avatar = f.avatar === undefined ? undefined : validAvatar(f.avatar); // missing = unchanged, '' = removed
  const { name, role, mine } = await checked(deps, who.id, f);
  need(avatar !== null, 'bad_avatar');
  const r = await writeProfile(deps, who.id, mine, name, role, avatar ?? undefined);
  await reply({ v: 2, type: 'profile.saved', client_id: f.client_id, name, role: r });
}

/**
 * Global admin (checked by the caller), for a person who never signed in: an invitee shows under a name taken from
 * their address until they pick theirs. Past their first sign-in it is their profile (`forbidden`): the admin would
 * overwrite the name they chose. member.profile = their name and function, with profile.save's checks; member.reinvite
 * = a new temporary password mailed by Cognito (the old one expires after 7 days).
 */
export async function member(deps: Deps, f: any, reply: (f: HubFrame) => Promise<boolean>) {
  need(str(f.client_id, 64) && str(f.person, 64));
  need(!!deps.users, 'invites_off');
  const id: string = f.person;
  need((await deps.users!.pending()).has(id), 'forbidden');
  let result: 'saved' | 'reinvited' = 'saved';
  if (f.type === 'member.reinvite') {
    need(await deps.users!.resend(id), 'forbidden'); // signed in meanwhile
    result = 'reinvited';
  } else {
    const { name, role, mine } = await checked(deps, id, f);
    await writeProfile(deps, id, mine, name, role);
  }
  const d = await directory(deps), since = (await deps.users!.pending()).get(id), role = d.roles.get(id);
  await reply({ v: 2, type: 'member.saved', client_id: f.client_id, result,
    person: { id, name: d.people.get(id) ?? id.slice(0, 6), ...(role ? { role } : {}), ...(since !== undefined ? { invite: inviteState(deps, since) } : {}) } });
}

/** Name and function of a profile frame, validated against the spaces of the person `id` (bad_name, bad_role, forbidden, name_taken). */
async function checked(deps: Deps, id: string, f: any) {
  const name = validName(f.name);
  need(!!name && !isAllName(name), 'bad_name'); // « All » reads as @all (protocol/everyone.ts)
  const role = f.role === undefined ? undefined : validRole(f.role); // missing (older tab) = unchanged
  need(role !== null, 'bad_role');
  const mine = (await deps.store.listSpaces()).filter(s => s.members.includes(id));
  need(mine.length > 0, 'forbidden');
  const k = nameKey(name!);
  const taken = mine.some(s => s.members.some(m => m !== id && !!s.names?.[m] && nameKey(s.names[m]) === k)
    || agentsOf(s).some(a => nameKey(a) === k));
  need(!taken, 'name_taken');
  return { name: name!, role: role ?? undefined, mine };
}

/**
 * The tutorial read the person's first name (hub/src/welcome.ts): it becomes their display name, unless they already
 * chose one (any name other than the standalone's placeholder « Admin ») or another member or agent bears it.
 */
export async function setFirstName(deps: Deps, id: string, raw: string): Promise<void> {
  const name = validName(raw); if (!name || isAllName(name)) return;
  const mine = (await deps.store.listSpaces()).filter(s => s.members.includes(id));
  if (!mine.length || !mine.every(s => !s.names?.[id] || s.names[id] === 'Admin')) return;
  const k = nameKey(name);
  if (mine.some(s => s.members.some(m => m !== id && !!s.names?.[m] && nameKey(s.names[m]) === k) || agentsOf(s).some(a => nameKey(a) === k))) return;
  await writeProfile(deps, id, mine, name, undefined);
}

/** Writes the person's name, function and photo in each of their spaces and tells the connected members; returns the function kept. */
async function writeProfile(deps: Deps, id: string, mine: Space[], name: string, role: string | undefined, avatar?: string) {
  // One function for the person, the same in every space: the first one found when unchanged.
  const r = role ?? mine.map(s => s.roles?.[id]).find(x => x) ?? '';
  for (const s of mine) {
    if (s.names?.[id] === name && (s.roles?.[id] ?? '') === r && (avatar === undefined || (s.avatars?.[id] ?? '') === avatar)) continue;
    if (!await deps.store.setProfile(s.id, id, name, r, avatar)) continue; // removed from it meanwhile
    const { [id]: _, ...others } = s.roles ?? {};
    const { [id]: _a, ...otherAvatars } = s.avatars ?? {};
    const avatars = avatar === undefined ? s.avatars : avatar ? { ...otherAvatars, [id]: avatar } : otherAvatars;
    if (!s.archived) await notifyMembers(deps, { ...s, names: { ...(s.names ?? {}), [id]: name }, roles: r ? { ...others, [id]: r } : others, avatars });
  }
  return r;
}
