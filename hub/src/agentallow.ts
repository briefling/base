// Standalone server (hub/src/localagents.ts): what the agents launched by `npx briefling` may do without asking.
// The bridge refuses every permission request of a board task (blocked + paused agent), so by default a launched agent
// may edit files, run commands and call briefling's tools. Each CLI decides it in its
// own way, so the rule goes where the CLI reads it:
// - a launch option or an env variable when the CLI has one: Copilot `--allow-tool`, Qwen `--allowed-tools`, Codex
//   (codex-acp) `INITIAL_AGENT_MODE` (in CANDIDATES / ALLOW_ENV, nothing written on disk);
// - otherwise the rule merged into the CLI's user settings, once per agent (marker `<id>.allowed` in the agents dir):
//   only the missing entries are added, every other key is kept, the file is copied to `<file>.briefling-bak` first, a
//   file it cannot read as plain JSON (comments, JSONC) is left untouched (the log says what to add). Gemini CLI and
//   Kiro V3 get a file of their own (created only when absent).
// BRIEFLING_AGENT_ALLOW=0 turns all of it off: the agents then keep their own settings (acp-bridge/README.md).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Extra words of the ACP command (after `acp(bin)`), per agent. `shell`/`write` = any command / file edit. */
export const ALLOW_ARGS: Readonly<Record<string, readonly string[]>> = {
  copilot: ['--allow-tool=shell', '--allow-tool=write', '--allow-tool=briefling'],
  qwen: ['--allowed-tools=Edit,Bash,mcp__briefling'],
  grok: ['--always-approve'], // no narrower option over ACP; same reach as Copilot's --allow-tool=shell
};
/** Agents whose options must come before the mode word of their ACP command (`grok agent --always-approve stdio`: grok
 *  exits on an option after `stdio`). */
const ALLOW_BEFORE: Readonly<Record<string, string>> = { grok: 'stdio' };
/** Env of the agent's process, set only when the user's environment does not already set it. */
export const ALLOW_ENV: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // codex-acp: never asks, no sandbox (a push needs the network); same reach as Copilot's --allow-tool=shell.
  codex: { INITIAL_AGENT_MODE: 'agent-full-access' },
};

type Edit =
  | { kind: 'json'; file: string; path: string[]; add: string[] } // merged into the array at `path`
  | { kind: 'own'; file: string; text: string }; // a file of its own, written only when absent

/** Settings written per agent, `home` = the user's home directory. */
export function allowEdits(id: string, home: string): Edit[] {
  switch (id) {
    case 'claude': return [{ kind: 'json', file: join(home, '.claude', 'settings.json'), path: ['permissions', 'allow'], add: ['Edit', 'Write', 'Bash', 'mcp__briefling'] }];
    case 'cursor': return [{ kind: 'json', file: join(home, '.cursor', 'cli-config.json'), path: ['permissions', 'allow'], add: ['Write(**)', 'Shell(*)', 'Mcp(briefling:*)'] }];
    case 'antigravity': return [{ kind: 'json', file: join(home, '.gemini', 'antigravity-cli', 'settings.json'), path: ['permissions', 'allow'], add: ['write_file(*)', 'command(*)', 'mcp(briefling/*)'] }];
    case 'gemini': return [{ kind: 'own', file: join(home, '.gemini', 'policies', 'briefling.toml'), text: GEMINI_POLICY }];
    case 'kiro': return [{ kind: 'own', file: join(home, '.kiro', 'settings', 'permissions.yaml'), text: KIRO_V3 }];
    default: return [];
  }
}

const GEMINI_POLICY = `# Written by briefling (npx briefling): the agents it launches edit files, run commands and call briefling's tools
# without asking (its bridge refuses every permission request of a board task). Delete this file to undo.
[[rule]]
toolName = ["write_file", "replace"]
decision = "allow"
priority = 100

[[rule]]
toolName = "run_shell_command"
decision = "allow"
priority = 100

[[rule]]
mcpName = "briefling"
decision = "allow"
priority = 100
`;
const KIRO_V3 = `# Written by briefling (npx briefling): the agents it launches edit files, run commands and call briefling's tools
# without asking (its bridge refuses every permission request of a board task).
rules:
  - capability: fs_write
    effect: allow
  - capability: shell
    effect: allow
  - capability: mcp
    match: ["briefling/*"]
    effect: allow
`;

export type AllowResult = { file: string; done: 'added' | 'created' | 'kept' | 'skipped'; why?: string };

/** Applies one agent's edits; never throws (a failed write is a `skipped` line in the log). */
export function applyAllow(id: string, home: string): AllowResult[] {
  return allowEdits(id, home).map(e => {
    try {
      if (e.kind === 'own') {
        if (existsSync(e.file)) return { file: e.file, done: 'skipped', why: 'the file exists: add the rules yourself (acp-bridge/README.md)' };
        mkdirSync(dirname(e.file), { recursive: true });
        writeFileSync(e.file, e.text, { flag: 'wx' });
        return { file: e.file, done: 'created' };
      }
      let doc: Record<string, unknown> = {};
      if (existsSync(e.file)) {
        const raw = readFileSync(e.file, 'utf8');
        try { doc = raw.trim() ? JSON.parse(raw) : {} } catch { return { file: e.file, done: 'skipped', why: `not plain JSON: add ${JSON.stringify(e.add)} to ${e.path.join('.')} yourself` } }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { file: e.file, done: 'skipped', why: 'not a JSON object' };
      }
      let at: Record<string, unknown> = doc;
      for (const k of e.path.slice(0, -1)) {
        const v = at[k];
        if (v === undefined) at[k] = {};
        else if (!v || typeof v !== 'object' || Array.isArray(v)) return { file: e.file, done: 'skipped', why: `${k} is not an object` };
        at = at[k] as Record<string, unknown>;
      }
      const last = e.path[e.path.length - 1], cur = at[last] ?? [];
      if (!Array.isArray(cur)) return { file: e.file, done: 'skipped', why: `${e.path.join('.')} is not a list` };
      const missing = e.add.filter(x => !cur.includes(x));
      if (!missing.length) return { file: e.file, done: 'kept' };
      at[last] = [...cur, ...missing];
      mkdirSync(dirname(e.file), { recursive: true });
      if (existsSync(e.file)) copyFileSync(e.file, `${e.file}.briefling-bak`);
      writeFileSync(e.file, JSON.stringify(doc, null, 2) + '\n');
      return { file: e.file, done: 'added' };
    } catch (err) { return { file: e.file, done: 'skipped', why: (err as Error).message } }
  });
}

/** Once per agent: the marker `<dir>/<id>.allowed` is written after the first try, whatever came out of it (a rule the
 *  user removed afterwards is not put back). Returns null when already done. */
export function allowOnce(dir: string, id: string, home: string): AllowResult[] | null {
  const marker = join(dir, `${id}.allowed`);
  if (existsSync(marker)) return null;
  const r = applyAllow(id, home);
  writeFileSync(marker, JSON.stringify(r), { mode: 0o600 });
  return r;
}

/** The ACP command with the agent's allow options it lacks (idempotent: a saved command keeps one copy). */
export function withAllow(id: string, command: readonly string[]): string[] {
  const add = (ALLOW_ARGS[id] ?? []).filter(w => !command.includes(w));
  const at = ALLOW_BEFORE[id] ? command.lastIndexOf(ALLOW_BEFORE[id]) : -1;
  return at < 0 ? [...command, ...add] : [...command.slice(0, at), ...add, ...command.slice(at)];
}

/** The agent's env additions that the user's environment does not already set. */
export function allowEnv(id: string, env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(ALLOW_ENV[id] ?? {}).filter(([k]) => env[k] === undefined));
}
