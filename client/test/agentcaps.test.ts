import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capRows, capWarn } from '../src/agentcaps.ts';
import { AGENT_FEATURES, FEATURE_IDS, featuresOf, lacking, toolsReported } from '../../protocol/agentcaps.ts';

const HERMES = [...new Set(Object.values(AGENT_FEATURES).flat())];
const ACP = HERMES.filter(t => !['preview_share', 'voice_open', 'secret_totp', 'request_elevation'].includes(t));

test('capRows: every feature in order, on when all its tools are there; nothing announced = unknown', () => {
  assert.equal(capRows(undefined), null);
  assert.equal(capRows(null), null);
  const r = capRows(ACP)!;
  assert.deepEqual(r.map(x => x.feature), FEATURE_IDS);
  assert.deepEqual(r.filter(x => !x.on).map(x => x.feature), ['preview', 'voice', 'secrets', 'elevation']);
  assert.ok(capRows(HERMES)!.every(x => x.on));
  assert.ok(capRows([])!.every(x => !x.on), 'an empty list is known: nothing');
});

test('capWarn: what the agent in charge or an applet runner lacks; unknown never warns', () => {
  assert.equal(capWarn(undefined, 'default'), null);
  assert.deepEqual(capWarn(ACP, 'default'), []);
  assert.deepEqual(capWarn(ACP, 'applet'), []);
  assert.deepEqual(capWarn(['turn_outcome', 'propose_thread', 'ask_choices', 'propose_plan'], 'default'), ['reading', 'reminders', 'applets']);
  assert.deepEqual(capWarn(['space_threads'], 'applet'), ['cards', 'reading'], 'a feature needs all its tools');
});

test('toolsReported: valid names only, deduped, sorted; anything but a list = not reported', () => {
  assert.equal(toolsReported(undefined), undefined);
  assert.equal(toolsReported('turn_outcome'), undefined);
  assert.deepEqual(toolsReported(['turn_outcome', 'ask_choices', 'turn_outcome', 'X', '', 3, 'a'.repeat(60)]), ['ask_choices', 'turn_outcome']);
  assert.equal(toolsReported(Array.from({ length: 500 }, (_, i) => `t${i}`))!.length, 120);
  assert.deepEqual(featuresOf(['applet_list', 'applet_propose']), ['applets']);
  assert.equal(lacking(null, ['cards']), null);
});
