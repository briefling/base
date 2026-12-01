import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueText, listCount, profileErrors, formProfile, profileDiff, radarForm, radarFormError, radarPayload, radarRunning, rejectPayload, settingsChanged } from '../src/radarcfg.ts';
import { emptyRadarConfig, profileIn, type RadarConfig } from '../../protocol/radar.ts';
import { translate, type Key, type Params } from '../src/i18n.ts';

const P = { product: 'Hub.\nFor teams.', competitors: ['Linear: tickets'], tech: ['Claude: model'], sources: ['https://github.com/a/b/issues'] };
const cfg = (x: Partial<RadarConfig> = {}): RadarConfig => ({ ...emptyRadarConfig('s'), version: 3, ...x });

test('radar form: the proposal waiting for validation is shown first, else the validated profile, one item per line', () => {
  const f = radarForm(cfg({ profile: { ...P, by: 'blair', at: 1 }, proposed: { ...P, competitors: ['A: x', 'B: y'], agent: 'milan', at: 2 } }), 'gaston', ['gaston']);
  assert.equal(f.competitors, 'A: x\nB: y');
  assert.equal(radarForm(cfg({ profile: { ...P, by: 'blair', at: 1 } }), 'gaston', ['gaston']).competitors, 'Linear: tickets');
  assert.equal(radarForm(cfg({ agent: 'gone' }), 'gaston', ['gaston']).agent, 'gaston', 'an agent no longer in the space: the default one');
});

test('radar form: validating sends the edited profile (blank lines dropped), saving only the settings', () => {
  const f = { ...radarForm(cfg({ proposed: { ...P, agent: 'milan', at: 2 } }), 'gaston', ['gaston']), tech: 'Claude: model\n\n  Lambda: hub  \n' };
  assert.deepEqual(formProfile(f)?.tech, ['Claude: model', 'Lambda: hub']);
  assert.deepEqual(radarPayload(f, 's', 'c', true).profile?.tech, ['Claude: model', 'Lambda: hub']);
  assert.equal('profile' in radarPayload(f, 's', 'c', false), false);
  assert.equal(radarFormError({ ...f, product: 'a\nb\nc\nd' }, cfg(), true), 'profile', 'more than 3 lines of product');
  assert.equal(radarFormError({ ...f, sources: 'http://x' }, cfg(), true), 'profile');
  assert.equal(radarFormError({ ...f, rhythm: 'daily' }, cfg(), false), 'no_profile', 'a rhythm needs a validated profile');
  assert.equal(radarFormError({ ...f, rhythm: 'daily' }, cfg({ profile: { ...P, by: 'b', at: 1 } }), false), null);
});

test('radar form: changed settings and a run under way', () => {
  const c = cfg();
  const f = radarForm(c, 'gaston', ['gaston']);
  assert.equal(settingsChanged(f, c, 'gaston'), false);
  assert.equal(settingsChanged({ ...f, detectors: { ...f.detectors, tech: false } }, c, 'gaston'), true);
  assert.equal(settingsChanged({ ...f, product: 'x' }, c, 'gaston'), false, 'the profile is saved by Validate only');
  const run = { kind: 'pass' as const, at: 1000, by: 'b', result: 'started' as const, thread: 't' };
  assert.equal(radarRunning(cfg({ run }), 2000), true);
  assert.equal(radarRunning(cfg({ run: { ...run, ended: 1500 } }), 2000), false, 'its turn ended');
  assert.equal(radarRunning(cfg({ run }), 1000 + 30 * 60_000), false, 'too old');
  assert.equal(radarRunning(cfg({ run: { ...run, result: 'unreached' } }), 2000), false);
});

test('radar form: the ignore list is edited and sent with the profile; a pass correction shows what it changes, and can be rejected', () => {
  const c = cfg({ profile: { ...P, by: 'blair', at: 1 }, proposed: { ...P, competitors: [], ignore: ['Enterprise SSO'], agent: 'milan', at: 2, why: 'Twice: not our market.', from: ['a'.repeat(22), 'b'.repeat(22)] } });
  const f = radarForm(c, 'gaston', ['gaston']);
  assert.equal(f.ignore, 'Enterprise SSO');
  assert.deepEqual(radarPayload({ ...f, ignore: 'Enterprise SSO\n\n Big banks ' }, 's', 'c', true).profile?.ignore, ['Enterprise SSO', 'Big banks']);
  assert.deepEqual(formProfile({ ...radarForm(cfg({ profile: { ...P, by: 'b', at: 1 } }), 'g', ['g']) })?.ignore, [], 'a profile validated before the list: empty');
  assert.deepEqual(profileDiff(c), { product: false, lists: [{ list: 'competitors', added: [], removed: ['Linear: tickets'] }, { list: 'ignore', added: ['Enterprise SSO'], removed: [] }] });
  assert.equal(profileDiff(cfg({ profile: { ...P, by: 'b', at: 1 }, proposed: { ...P, agent: 'm', at: 2 } })), null, 'a profile pass proposal is not a correction');
  assert.deepEqual(rejectPayload(c, 's', 'c'), { type: 'radarcfg.reject', client_id: 'c', space: 's', version: 3 });
});

const fr = (k: Key, p?: Params) => translate('fr', k, p), en = (k: Key, p?: Params) => translate('en', k, p);
const many = (n: number, s = 'Item') => Array.from({ length: n }, (_, i) => `${s} ${i + 1}: why`).join('\n');

test('radar form: each refusal names its field and its rule, line numbers are the textarea\'s (blank lines count)', () => {
  const f = { ...radarForm(cfg({ proposed: { ...P, agent: 'milan', at: 2 } }), 'gaston', ['gaston']),
    competitors: `Linear: tickets\n\n${'x'.repeat(161)}`, sources: 'https://ok.example/a\nhttp://github.com/a/b\nnot a url' };
  const errs = profileErrors(f);
  assert.deepEqual(errs.map(e => issueText(e, fr)), [
    'Concurrents : ligne 3 trop longue (160 car. max).',
    'Sources : ligne 2, http:// refusé, https seulement.',
    'Sources : ligne 3, pas une URL https.']);
  assert.equal(issueText(errs[0], en), 'Competitors: line 3 too long (160 characters max).');
  assert.equal(formProfile(f), null, 'the form refuses exactly what it names');
  assert.deepEqual(profileErrors({ ...f, competitors: 'Linear: tickets', sources: 'https://ok.example/a' }), []);
  assert.deepEqual(profileErrors({ ...f, product: '', competitors: 'a', sources: '' }).map(e => issueText(e, fr)), ['Produit : obligatoire.']);
  assert.deepEqual(profileErrors({ ...f, product: 'a\nb\nc\nd', competitors: 'a', sources: '' }).map(e => issueText(e, fr)), ['Produit : 4 lignes, 3 au plus.']);
  assert.deepEqual(profileErrors({ ...f, competitors: 'a\tb', sources: '' }).map(e => issueText(e, fr)), ['Concurrents : ligne 1, caractère invisible (tabulation…).']);
  assert.deepEqual(profileErrors({ ...f, competitors: 'a', sources: `https://x.example/${'a'.repeat(500)}` }).map(e => e.code), ['item_long']);
});

test('radar form: a list past its advised size is a warning, refused only past the hard cap (×3)', () => {
  const f = { ...radarForm(cfg({ proposed: { ...P, agent: 'milan', at: 2 } }), 'gaston', ['gaston']), competitors: many(12) };
  assert.deepEqual(listCount(f, 'competitors'), { n: 12, max: 12, hard: 36, long: false, over: false });
  const long = { ...f, competitors: many(13) + '\n\n' };
  assert.deepEqual(listCount(long, 'competitors'), { n: 13, max: 12, hard: 36, long: true, over: false }, 'blank lines do not count');
  assert.equal(formProfile(long)?.competitors.length, 13, '13 competitors: accepted');
  assert.equal(formProfile({ ...f, competitors: many(36), tech: many(75) })?.tech.length, 75, 'at the hard caps: accepted');
  const over = { ...f, competitors: many(37) };
  assert.equal(listCount(over, 'competitors').over, true);
  assert.deepEqual(profileErrors(over).map(e => issueText(e, fr)), ['Concurrents : 37 lignes, 36 au plus.']);
  assert.equal(formProfile(over), null);
  assert.equal(profileIn({ ...P, competitors: many(37).split('\n') }), null, 'the hub refuses past the hard cap too');
  assert.equal(profileIn({ ...P, sources: Array(501).fill('') }), null, 'a frame with too many raw lines: refused before counting');
});
