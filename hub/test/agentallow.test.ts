// What the agents launched by `npx briefling` may do without asking (hub/src/agentallow.ts): launch options, env, the
// settings merged once into each CLI's own file, and the launch itself through a fake uvx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowEnv, allowOnce, applyAllow, withAllow } from '../src/agentallow.ts';
import { CANDIDATES, LocalAgents, scan } from '../src/localagents.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'allow-'));
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));

test('allow: Copilot gets shell, write and briefling; Qwen its --allowed-tools; once only; the others unchanged', () => {
  const cop = CANDIDATES.find(c => c.id === 'copilot')!.acp('copilot');
  assert.deepEqual(withAllow('copilot', cop), ['copilot', '--acp', '--stdio', '--allow-tool=shell', '--allow-tool=write', '--allow-tool=briefling']);
  assert.deepEqual(withAllow('copilot', withAllow('copilot', cop)), withAllow('copilot', cop), 'a saved command keeps one copy');
  assert.deepEqual(withAllow('qwen', ['qwen', '--acp']), ['qwen', '--acp', '--allowed-tools=Edit,Bash,mcp__briefling']);
  assert.deepEqual(withAllow('kiro', ['kiro-cli', 'acp']), ['kiro-cli', 'acp']);
  // grok exits on an option after `stdio`: it goes before
  assert.deepEqual(withAllow('grok', ['grok', 'agent', 'stdio']), ['grok', 'agent', '--always-approve', 'stdio']);
  assert.deepEqual(withAllow('grok', withAllow('grok', ['grok', 'agent', 'stdio'])), ['grok', 'agent', '--always-approve', 'stdio']);
  // install.sh carries the commands unquoted: no word of an allow option may need quoting
  for (const c of CANDIDATES) for (const w of withAllow(c.id, c.acp('{bin}'))) assert.doesNotMatch(w, /[\s|']/, `${c.id}: ${w}`);
});

test('allow: Codex through INITIAL_AGENT_MODE, unless the user set it', () => {
  assert.deepEqual(allowEnv('codex', {}), { INITIAL_AGENT_MODE: 'agent-full-access' });
  assert.deepEqual(allowEnv('codex', { INITIAL_AGENT_MODE: 'read-only' }), {});
  assert.deepEqual(allowEnv('claude', {}), {});
});

test('allow: Claude settings merged, nothing else touched, a backup kept; already there = kept', () => {
  const home = tmp(), f = join(home, '.claude', 'settings.json');
  mkdirSync(join(home, '.claude'));
  writeFileSync(f, JSON.stringify({ model: 'opus', permissions: { allow: ['Bash', 'Read(*)'], deny: ['Read(.env)'] } }));
  assert.deepEqual(applyAllow('claude', home), [{ file: f, done: 'added' }]);
  assert.deepEqual(json(f), { model: 'opus', permissions: { allow: ['Bash', 'Read(*)', 'Edit', 'Write', 'mcp__briefling'], deny: ['Read(.env)'] } });
  assert.deepEqual(json(`${f}.briefling-bak`).permissions.allow, ['Bash', 'Read(*)']);
  assert.deepEqual(applyAllow('claude', home), [{ file: f, done: 'kept' }]);
});

test('allow: a missing file is created; JSONC or a wrong shape is left as it is, with what to add', () => {
  const home = tmp();
  assert.equal(applyAllow('cursor', home)[0].done, 'added');
  assert.deepEqual(json(join(home, '.cursor', 'cli-config.json')), { permissions: { allow: ['Write(**)', 'Shell(*)', 'Mcp(briefling:*)'] } });
  const ag = join(home, '.gemini', 'antigravity-cli', 'settings.json'), body = '{ // mine\n "permissions": {} }';
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true }); writeFileSync(ag, body);
  const r = applyAllow('antigravity', home)[0];
  assert.equal(r.done, 'skipped'); assert.match(r.why!, /mcp\(briefling\/\*\)/);
  assert.equal(readFileSync(ag, 'utf8'), body, 'untouched');
  writeFileSync(ag, JSON.stringify({ permissions: { allow: 'x' } }));
  assert.equal(applyAllow('antigravity', home)[0].done, 'skipped');
});

test('allow: Gemini and Kiro get a file of their own, never over an existing one', () => {
  const home = tmp();
  const [g] = applyAllow('gemini', home), [k] = applyAllow('kiro', home);
  assert.equal(g.done, 'created'); assert.match(readFileSync(g.file, 'utf8'), /mcpName = "briefling"/);
  assert.equal(k.done, 'created'); assert.match(readFileSync(k.file, 'utf8'), /capability: mcp/);
  writeFileSync(k.file, 'rules: []\n');
  assert.equal(applyAllow('kiro', home)[0].done, 'skipped');
  assert.equal(readFileSync(k.file, 'utf8'), 'rules: []\n');
});

test('allow: once per agent (a rule the user removed later is not put back)', () => {
  const home = tmp(), dir = tmp(), f = join(home, '.claude', 'settings.json');
  assert.equal(allowOnce(dir, 'claude', home)![0].done, 'added');
  writeFileSync(f, '{}');
  assert.equal(allowOnce(dir, 'claude', home), null);
  assert.equal(readFileSync(f, 'utf8'), '{}');
});

test('allow: the launch carries the options, the env and the merge; off = the bare command', { skip: process.platform === 'win32' }, async () => {
  const d = tmp(), home = tmp();
  writeFileSync(join(d, 'uvx'), '#!/bin/sh\nprev=; for a in "$@"; do [ "$prev" = --env ] && e="$a"; prev="$a"; done\nprintf \'%s\\n\' "$@" > "$e.args"; env > "$e.envs"; : > "$e"\nexec sleep 60\n');
  chmodSync(join(d, 'uvx'), 0o755);
  for (const b of ['copilot', 'claude', 'npx']) { writeFileSync(join(d, b), '#!/bin/sh\n'); chmodSync(join(d, b), 0o755) }
  const p0 = process.env.PATH; process.env.PATH = `${d}:${p0}`;
  const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); assert.ok(ok()) };
  try {
    const s = await scan({ path: d, ports: { vllm: 1, ollama: 1, llamacpp: 1 }, allow: true });
    assert.deepEqual(s.agents.find(a => a.id === 'copilot')!.command.slice(3), ['--allow-tool=shell', '--allow-tool=write', '--allow-tool=briefling'], 'the screen shows what runs');
    const on = join(d, 'on'), m = new LocalAgents(on, d, 'http://127.0.0.1:1', 'F', () => {}, { home });
    await m.start('copilot', ['copilot', '--acp', '--stdio'], null);
    await m.start('codex', ['npx', '-y', 'codex-acp'], null);
    await m.start('claude', ['npx', '-y', 'claude-agent-acp'], null);
    await until(() => ['copilot', 'codex', 'claude'].every(id => existsSync(join(on, `${id}.env.envs`))));
    const args = readFileSync(join(on, 'copilot.env.args'), 'utf8').trim().split('\n');
    assert.deepEqual(args.slice(args.indexOf('--') + 1), ['copilot', '--acp', '--stdio', '--allow-tool=shell', '--allow-tool=write', '--allow-tool=briefling']);
    assert.match(readFileSync(join(on, 'codex.env.envs'), 'utf8'), /^INITIAL_AGENT_MODE=agent-full-access$/m);
    assert.ok(json(join(home, '.claude', 'settings.json')).permissions.allow.includes('mcp__briefling'));
    assert.ok(existsSync(join(on, 'claude.allowed')));
    for (const id of ['copilot', 'codex', 'claude']) await m.stop(id);
    const off = join(d, 'off'), m2 = new LocalAgents(off, d, 'http://127.0.0.1:1', 'F', () => {}, null);
    await m2.start('copilot', ['copilot', '--acp', '--stdio'], null);
    await until(() => existsSync(join(off, 'copilot.env.args')));
    const a2 = readFileSync(join(off, 'copilot.env.args'), 'utf8').trim().split('\n');
    assert.deepEqual(a2.slice(a2.indexOf('--') + 1), ['copilot', '--acp', '--stdio'], 'BRIEFLING_AGENT_ALLOW=0');
    await m2.stop('copilot');
  } finally { process.env.PATH = p0 }
});
