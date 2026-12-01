// `<AppUrl>/install.sh`: the one-line setup of an ACP agent of the user's machine (hub/src/install.sh, filled here).
//   curl -fsSL <AppUrl>/install.sh | sh -s -- '<invitation link>'
// Served by the standalone server (hub/src/server.ts) and deployed with the app (infra/app.ts), like agent.md. The
// agents, their binaries and ACP commands come from CANDIDATES (hub/src/localagents.ts), the bridge's version from
// protocol/bridge-release.ts: the script installs exactly the bridge this hub announces, which then updates itself.
// Static and generic: no code in it (the link carries it), no secret.
import { readFileSync } from 'node:fs';
import { BRIDGE_RELEASE } from '../../protocol/bridge-release.ts';
import { CANDIDATES } from './localagents.ts';

/** Node.js installed by the script when an agent needs npx and the machine has no Node 22+ (current LTS, its
 *  SHASUMS256.txt checked before unpacking). */
export const INSTALL_NODE = '24.22.3';

// Next to this file in a checkout; next to the bundle in the npm package (scripts/build-npm.ts copies it there).
const SRC = new URL('./install.sh', import.meta.url);

/** One table line per agent: id|label|binaries|npx|http|ACP command ({bin} = the binary found). */
export function agentRows(): string {
  return CANDIDATES.map(c => {
    const cmd = c.acp('{bin}');
    if (cmd.some(w => /[\s|']/.test(w))) throw new Error(`install.sh: ${c.id}: a word of its ACP command needs quoting`);
    return [c.id, c.label, c.bins.join(' '), c.needs === 'npx' ? 'npx' : '', c.mcpHttp ? 'http' : '', cmd.join(' ')].join('|');
  }).join('\n');
}

/** The script for the hub at `appUrl`. The bridge release is a parameter for the tests. */
export function installScript(appUrl: string, bridge = BRIDGE_RELEASE.version, src = readFileSync(SRC, 'utf8')): string {
  const app = appUrl.replace(/\/+$/, '');
  if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(app)) throw new Error(`install.sh: unexpected app URL ${app}`);
  if (!/^\d+\.\d+\.\d+$/.test(bridge)) throw new Error(`install.sh: unexpected bridge version ${bridge}`);
  const out = src.replaceAll('__APP_URL__', app).replaceAll('__BRIDGE_VERSION__', bridge)
    .replaceAll('__NODE_VERSION__', INSTALL_NODE).replace('__AGENTS__', agentRows());
  if (/__[A-Z_]+__/.test(out)) throw new Error(`install.sh: placeholder left: ${/__[A-Z_]+__/.exec(out)![0]}`);
  return out;
}
