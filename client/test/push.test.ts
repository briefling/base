import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushApp, showAskBanner, askLaterActive, ASK_LATER_MS, bellCut, b64urlToBytes, sameKey, pushPlan, focusedOn, openConvOf, missedTap, MISSED_RECENT_MS, shownKey, shownOverflow, notificationOf, notifMsg, setBadge, shellKey, SHELL, pendingTarget, NOTIF_TTL } from '../src/push.ts';
import { splitMsg } from '../src/link.ts';

test('b64urlToBytes / sameKey: the VAPID key compared byte for byte (rotated key = re-subscribe)', () => {
  const key = Buffer.from([4, 250, 251, 1, 2, 3, 62, 63]).toString('base64url');
  assert.deepEqual([...b64urlToBytes(key)], [4, 250, 251, 1, 2, 3, 62, 63]);
  assert.ok(sameKey(b64urlToBytes(key).buffer, key));
  assert.ok(!sameKey(b64urlToBytes(key).buffer, Buffer.from([4, 250, 251, 1, 2, 3, 62, 64]).toString('base64url')));
  assert.ok(!sameKey(null, key));
});

test('pushPlan: follows the bell and the permission; another account\'s subscription is dropped first', () => {
  assert.equal(pushPlan(true, false, 'granted', false, null, 'me'), 'off', 'no PushManager (iOS Safari tab)');
  assert.equal(pushPlan(true, true, 'granted', false, null, 'me'), 'subscribe');
  assert.equal(pushPlan(true, true, 'granted', true, 'me', 'me'), 'subscribe', 'refreshed at every connection');
  assert.equal(pushPlan(true, true, 'default', false, null, 'me'), 'off', 'permission not given yet');
  assert.equal(pushPlan(true, true, 'denied', true, 'me', 'me'), 'unsubscribe');
  assert.equal(pushPlan(false, true, 'granted', true, 'me', 'me'), 'unsubscribe', 'bell turned off');
  assert.equal(pushPlan(false, true, 'granted', false, null, 'me'), 'off');
  assert.equal(pushPlan(true, true, 'granted', true, 'alice', 'me'), 'unsubscribe', 'alice\'s pushes must not reach me');
});

test('focusedOn: only a visible AND focused window on THIS conversation silences its push', () => {
  const u = (h: string) => `https://briefling.test/${h}`;
  assert.ok(!focusedOn([], 't1'));
  assert.ok(!focusedOn([{ focused: false, visibilityState: 'visible', url: u('#/civic/t1') }, { focused: true, visibilityState: 'hidden', url: u('#/civic/t1') }], 't1'));
  assert.ok(focusedOn([{ focused: false, visibilityState: 'hidden', url: u('#/civic') }, { focused: true, visibilityState: 'visible', url: u('#/civic/t1/m/m9') }], 't1'));
  assert.ok(!focusedOn([{ focused: true, visibilityState: 'visible', url: u('#/civic/t2') }], 't1'), 'another conversation on screen: shown');
  assert.ok(!focusedOn([{ focused: true, visibilityState: 'visible', url: u('#/civic/memory') }], ''), 'memory, Radar, reminder: always shown');
});

test('openConvOf: the conversation a route shows (thread, topic, Lounge feed, shelves, pinned applet), null for the other views', () => {
  assert.equal(openConvOf('#/civic/t1'), 't1');
  assert.equal(openConvOf('#/civic/t1/m/m9'), 't1');
  assert.equal(openConvOf('#/civic/lounge/x1-t'), 'x1-t');
  assert.equal(openConvOf('#/civic/lounge'), 'general-civic');
  assert.equal(openConvOf('#/civic/later/t3'), 't3');
  assert.equal(openConvOf('#/civic/applets/pin1/t4'), 't4');
  assert.equal(openConvOf('#/now/t5'), 't5');
  for (const h of ['', '#/now', '#/civic', '#/civic/memory', '#/civic/settings/members', '#/civic/radar', '#/civic/applets/pin1', '#/new-space']) assert.equal(openConvOf(h), null, h);
});

test('missedTap: only a notification shown while away counts, opened when it is the only one (a real trace)', () => {
  const n = (tag: string, at?: number, msg?: string, view?: string) => ({ tag, title: tag.toUpperCase(), space: 'briefling', thread: view ? '' : tag, ...(msg ? { msg } : {}), ...(view ? { view } : {}), ...(at !== undefined ? { at } : {}) });
  const offer = (...a: Parameters<typeof missedTap>) => missedTap(...a).offer?.tag ?? null;
  // 06:51:11 hidden, 06:51:39 push shown for the topic mwvpgq, 06:52:20 back without a tap: the centre (100, cleaned by
  // iOS) lost an old chantier's one, which the old diff offered. Now: the topic shown while away, gone from the centre.
  const hidden = 1_000_000, now = hidden + 69_000, tapped = n('mwvpgq-t', hidden + 28_000, 'mwvphc');
  const oldOnes = [n('mwt9vlbj', hidden - 86_400_000, 'mx'), n('memory', hidden - 129_600_000, undefined, 'memory')];
  assert.equal(offer([...oldOnes, tapped], hidden, [oldOnes[1]], now, 'general-briefling'), 'mwvpgq-t', 'the one shown while away, not the old chantier gone with it');
  // 07:35 and 07:39: back with nothing shown while away, an old memory reminder gone from the centre → nothing
  assert.deepEqual(missedTap(oldOnes, hidden, [oldOnes[0]], now, null), { offer: null, shown: 0 }, 'nothing shown while away: nothing, whatever left the centre');
  assert.equal(offer([tapped, n('b', hidden + 30_000, 'm2')], hidden, [], now, null), null, 'two shown while away: which one was tapped is unknown, nothing');
  assert.equal(offer([tapped], hidden, [tapped], now, null), null, 'still in the centre: not tapped (opened from the icon)');
  assert.equal(offer([tapped], hidden, [n('mwvpgq-t', hidden + 1, 'other')], now, null), 'mwvpgq-t', 'a sibling of the same conversation stays: still the one tapped');
  assert.equal(offer([tapped], hidden, [], hidden + 28_000 + MISSED_RECENT_MS, null), null, 'back 2 min after it was shown or later: nothing');
  assert.equal(offer([tapped], hidden, [], now, 'mwvpgq-t'), null, 'its conversation is open already');
  assert.equal(offer([tapped], hidden, null, now, null), 'mwvpgq-t', 'centre unreadable: the only one shown while away');
  assert.equal(offer([n('mem', hidden + 5_000, undefined, 'memory')], hidden, [], now, null), 'mem', 'a view (memory) opens too');
});

test('shownKey / shownOverflow: one key per notification shown, sorted by time, the oldest dropped past the max', () => {
  const k = [shownKey(2_000, 'b'), shownKey(1_795_000_000_000, 'a/x'), shownKey(30_000, 'c')];
  assert.equal(k[1], '/notif-shown/1795000000000-a%2Fx');
  assert.deepEqual(shownOverflow(['https://app/notif-trace/1', ...k.map(x => 'https://app' + x)], 2), ['https://app' + k[0]], 'the oldest, never a trace key');
  assert.deepEqual(shownOverflow(k, 5), []);
});

test('notificationOf: our payload only, tag = thread, url = the thread route', () => {
  assert.deepEqual(notificationOf({ title: 'Sensor fix', body: 'Your turn · Civic', thread: 't1', space: 'civic' }),
    { title: 'Sensor fix', body: 'Your turn · Civic', tag: 't1', thread: 't1', space: 'civic', url: '/#/civic/t1' });
  for (const bad of [null, 'x', { title: 'a', body: 'b', thread: 't1' }, { title: '', body: 'b', thread: 't', space: 's' }, { title: 'a', body: 'b', thread: 1, space: 's' }])
    assert.equal(notificationOf(bad), null);
  assert.equal(notificationOf({ title: 'a', body: 'b', thread: '../x', space: 'a/b' })!.url, '/#/a%2Fb/..%2Fx');
});

test('notificationOf: the message it is about rides along, the URL is its message link (new window jumps to it)', () => {
  const n = notificationOf({ title: 'Milan · Sensor fix', body: 'Tu valides ?', thread: 't1', space: 'civic', msg: 'm42' })!;
  assert.equal(n.msg, 'm42');
  assert.equal(n.url, '/#/civic/t1/m/m42');
  assert.deepEqual(splitMsg(n.url.slice(1)), { route: '#/civic/t1', msg: 'm42' }, 'the client router reads it back');
  assert.equal(notificationOf({ title: 'a', body: 'b', thread: 't1', space: 's', msg: 'a/b' })!.url, '/#/s/t1/m/a%2Fb');
  for (const bad of [undefined, '', 7, 'x'.repeat(65)]) {
    const o = notificationOf({ title: 'a', body: 'b', thread: 't1', space: 's', msg: bad })!;
    assert.equal(o.url, '/#/s/t1'); assert.ok(!('msg' in o), 'a bad id is dropped, the thread still opens');
  }
  assert.equal(notifMsg('m1'), 'm1'); assert.equal(notifMsg(null), null); assert.equal(notifMsg({}), null);
});

test('notificationOf: a memory reminder has no thread, opens the space\'s Memory view, one per space', () => {
  assert.deepEqual(notificationOf({ title: 'Project memory', body: '3 memory entries to review in Civic', space: 'civic', view: 'memory' }),
    { title: 'Project memory', body: '3 memory entries to review in Civic', tag: 'memory:civic', thread: '', space: 'civic', view: 'memory', url: '/#/civic/memory' });
  assert.equal(notificationOf({ title: 'a', body: 'b', space: 'civic' }), null, 'neither a thread nor the memory view');
  assert.equal(notificationOf({ title: 'a', body: 'b', space: 'civic', view: 'other' }), null);
  assert.equal(notificationOf({ title: 'a', body: 'b', space: 'a/b', view: 'memory' })!.url, '/#/a%2Fb/memory');
});

test('notificationOf: the app badge total rides along, a bad value is dropped and the notification kept', () => {
  const base = { title: 'a', body: 'b', thread: 't1', space: 's' };
  assert.equal(notificationOf({ ...base, badge: 3 })!.badge, 3);
  assert.equal(notificationOf({ ...base, badge: 0 })!.badge, 0, '0 = clear the badge');
  assert.equal(notificationOf({ title: 'a', body: 'b', space: 's', view: 'memory', badge: 2 })!.badge, 2);
  for (const bad of [-1, 1.5, '3', 1e9, null, NaN]) {
    const n = notificationOf({ ...base, badge: bad });
    assert.ok(n && !('badge' in n), String(bad));
  }
  assert.ok(!('badge' in notificationOf(base)!), 'older hub: no badge, untouched');
});

test('setBadge: count set, 0 clears, nothing without the API, a refusal never throws', async () => {
  const calls: string[] = [];
  const nav = { setAppBadge: async (n: number) => { calls.push(`set ${n}`) }, clearAppBadge: async () => { calls.push('clear') } };
  await setBadge(nav, 4); await setBadge(nav, 0);
  assert.deepEqual(calls, ['set 4', 'clear']);
  await setBadge({}, 4); // Android, Firefox
  await setBadge({ setAppBadge: async () => { throw new DOMException('denied', 'NotAllowedError') }, clearAppBadge: async () => {} }, 1);
});

test('shellKey: same-origin app shell only, never the hub, the files bucket nor anything else', () => {
  const o = 'https://app.test';
  assert.equal(shellKey('https://app.test/?code=abc&state=x', o, true), '/', 'OAuth return = the index');
  assert.equal(shellKey('https://app.test/#/civic/t1', o, true), '/');
  assert.equal(shellKey('https://app.test/agent.md?code=x', o, true), null, 'agent page: not the app');
  assert.equal(shellKey('https://app.test/a/AAAAAAAAAAAAAAAAAAAAAA/#/civic/applets/x', o, true), '/', 'a pinned applet\'s app: the same page');
  assert.equal(shellKey('https://app.test/a/AAAAAAAAAAAAAAAAAAAAAA/manifest.webmanifest', o, false), null, 'its files: never cached by the worker');
  assert.equal(shellKey('https://app.test/a/short/', o, true), null);
  assert.equal(shellKey('https://app.test/app.js', o, false), '/app.js');
  assert.equal(shellKey('https://app.test/config.json?v=2', o, false), '/config.json');
  assert.equal(shellKey('https://app.test/sw.js', o, false), null);
  assert.equal(shellKey('https://files.s3.test/f/x', o, false), null);
  assert.equal(shellKey('https://evil.test/app.js', o, false), null);
  assert.ok(SHELL.includes('/'));
});

test('pushApp: briefling\'s own app notifies, never a pinned applet\'s app (a second iOS subscription = every notification twice)', () => {
  assert.equal(pushApp('/'), true);
  assert.equal(pushApp('/index.html'), true);
  assert.equal(pushApp('/a/AAAAAAAAAAAAAAAAAAAAAA/'), false);
});

test('showAskBanner: installed app, push supported, permission never asked, alerts on, not dismissed', () => {
  assert.ok(showAskBanner(true, true, 'default', true, false));
  assert.ok(!showAskBanner(false, true, 'default', true, false), 'browser tab: the bell is enough');
  assert.ok(!showAskBanner(true, false, 'default', true, false));
  assert.ok(!showAskBanner(true, true, 'granted', true, false), 'answered: gone');
  assert.ok(!showAskBanner(true, true, 'denied', true, false));
  assert.ok(!showAskBanner(true, true, 'default', false, false), 'bell turned off by hand');
  assert.ok(!showAskBanner(true, true, 'default', true, true), '« Later »');
});

test('askLaterActive: « Later » holds 7 days from its tap, then the banner is back; the old \'1\' (for good) no longer hides it', () => {
  const now = 1_800_000_000_000;
  assert.equal(askLaterActive(null, now), false, 'never tapped');
  assert.equal(askLaterActive('1', now), false, 'the old « for good » value: shown again');
  assert.equal(askLaterActive(String(now - 1000), now), true);
  assert.equal(askLaterActive(String(now - ASK_LATER_MS + 1), now), true, 'still within 7 days');
  assert.equal(askLaterActive(String(now - ASK_LATER_MS), now), false, '7 days later: back');
  assert.equal(askLaterActive(String(now + 60_000), now), false, 'a date ahead (clock changed) does not hide it for ever');
  assert.equal(askLaterActive('garbage', now), false);
});

test('bellCut: the header bell says « off » when alerts are off, notifications not allowed, or a pushable device has no subscription', () => {
  assert.equal(bellCut(true, 'granted', true, true, true), false, 'on, allowed, subscribed');
  assert.equal(bellCut(false, 'granted', true, true, true), true, 'alerts off by hand');
  assert.equal(bellCut(true, 'default', true, false, false), true, 'permission never asked (iOS reinstall)');
  assert.equal(bellCut(true, 'denied', true, true, false), true);
  assert.equal(bellCut(true, 'granted', true, true, false), true, 'allowed but no push subscription');
  assert.equal(bellCut(true, 'granted', true, false, false), false, 'sync not done yet: not judged');
  assert.equal(bellCut(true, 'granted', false, true, false), false, 'no push on this browser: the open-tab notification is all there is');
});

test('notificationOf: a reminder with its source conversation opens it on the card, tag per reminder; without, Reminders', () => {
  const n = notificationOf({ title: 'Coller le snippet', body: 'Rappels · Briefling', space: 'bf', view: 'reminders', thread: 't1', msg: 'm1' })!;
  assert.deepEqual([n.url, n.tag, n.thread, n.msg, n.view], ['/#/bf/t1/m/m1', 'reminders:bf:Coller le snippet', 't1', 'm1', undefined]);
  const o = notificationOf({ title: 'Payer', body: 'Rappels · Perso', space: 'p', view: 'reminders' })!;
  assert.deepEqual([o.url, o.view, o.thread], ['/#/p/reminders', 'reminders', '']);
});

test('pendingTarget: the stored tap opens once, only if fresh and well formed', () => {
  const now = 1_000_000;
  assert.deepEqual(pendingTarget({ space: 'jyd', thread: 't1', msg: 'm9', at: now - 5_000 }, now), { space: 'jyd', thread: 't1', msg: 'm9', at: now - 5_000 });
  assert.deepEqual(pendingTarget({ space: 'jyd', thread: '', view: 'memory', at: now }, now), { space: 'jyd', thread: '', view: 'memory', at: now });
  assert.equal(pendingTarget({ space: 'jyd', thread: 't1', at: now - NOTIF_TTL }, now), null, '60 s old: an ordinary start');
  assert.equal(pendingTarget({ space: 'jyd', thread: 't1', at: now + 1_000 }, now), null, 'from the future (clock moved)');
  assert.deepEqual(pendingTarget({ space: 'jyd', thread: 't1', msg: 7, at: now }, now), { space: 'jyd', thread: 't1', at: now }, 'bad msg dropped, thread kept');
  for (const bad of [null, 'x', {}, { space: '', thread: 't1', at: now }, { space: 'jyd', thread: 't1' }, { space: 'jyd', thread: '', at: now }, { space: 'x'.repeat(65), thread: 't', at: now }])
    assert.equal(pendingTarget(bad, now), null, JSON.stringify(bad));
});
