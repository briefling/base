import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_CARD_MAX, cleanCard } from '../../protocol/agentcard.ts';

test('cleanCard: control and invisible characters dropped, blank runs folded, trimmed', () => {
  assert.equal(cleanCard('  OS: macOS 15\t(arm64)  \r\nGPU:\u200b MLX\u0000\n\n\n\nRAM 32 GB  '), 'OS: macOS 15 (arm64)\nGPU: MLX\n\nRAM 32 GB');
  assert.equal(cleanCard('\u202eevil'), 'evil', 'no bidi override');
  assert.equal(cleanCard('   \n  '), '', 'empty = erase');
});

test('cleanCard: refused when not a string, too long or too many lines once cleaned', () => {
  assert.equal(cleanCard(undefined), null);
  assert.equal(cleanCard('x'.repeat(AGENT_CARD_MAX)), 'x'.repeat(AGENT_CARD_MAX));
  assert.equal(cleanCard('x'.repeat(AGENT_CARD_MAX + 1)), null);
  assert.equal(cleanCard(' '.repeat(AGENT_CARD_MAX + 10) + 'ok'), 'ok', 'measured after cleaning');
  assert.equal(cleanCard('a\n'.repeat(30)), 'a\n'.repeat(29) + 'a');
  assert.equal(cleanCard('a\n'.repeat(31)), null);
});
