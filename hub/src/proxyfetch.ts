// fetch through the proxy of the environment, for the server's own calls to the internet (the update check and download,
// hub/src/update.ts). Node's global fetch ignores HTTP(S)_PROXY unless the process was started with NODE_USE_ENV_PROXY=1
// (read once at start, too late for `npx briefling`), so on a machine whose only way out is a proxy the check failed with
// « fetch failed ». node:https's Agent takes the same variables at run time (`proxyEnv`, Node 22.21+; an older Node
// ignores the option and goes direct, as before). Loopback never goes through the proxy, whatever NO_PROXY says.
//
// The same request code serves the GitLab calls that need more than the global fetch (`nodeFetch`): an instance whose
// certificate the admin chose not to check (`insecure`: rejectUnauthorized off on that Agent only, never
// NODE_TLS_REJECT_UNAUTHORIZED, which would turn it off for the whole process), and the team hub's guard against an
// instance URL that leads inside the network (`guard`: every address the name resolves to is checked when the socket
// connects, so a DNS answer changed after the save is caught too).
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

const LOOPBACK = ['localhost', '127.0.0.1', '::1'];
const get = (env: NodeJS.ProcessEnv, k: string) => env[k] || env[k.toLowerCase()] || undefined;

/** The proxy settings Node's Agent reads, NO_PROXY completed with loopback; null without any proxy. */
export function proxyEnv(env: NodeJS.ProcessEnv): Record<string, string> | null {
  const https_ = get(env, 'HTTPS_PROXY'), http_ = get(env, 'HTTP_PROXY');
  if (!https_ && !http_) return null;
  const no = (get(env, 'NO_PROXY') ?? '').split(',').map(s => s.trim()).filter(Boolean);
  for (const h of LOOPBACK) if (!no.includes(h)) no.push(h);
  return { ...(https_ ? { HTTPS_PROXY: https_ } : {}), ...(http_ ? { HTTP_PROXY: http_ } : {}), NO_PROXY: no.join(',') };
}

/** An address of the machine or of a private network (loopback, RFC 1918, CGNAT, link-local — the cloud metadata
 *  endpoint —, benchmarking, unique-local, multicast, unspecified, the IPv4-mapped and NAT64 forms of those). */
export function privateAddress(ip: string): boolean {
  const x = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const v = isIP(x);
  if (v === 4) {
    const [a, b] = x.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return privateAddress(mapped[1]);
    if (/^::ffff:/.test(x)) return true; // mapped, hex form: refused rather than decoded
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2002:');
  }
  return false;
}

/** A host that is (or plainly names) the machine or a private network: an IP literal of one, `localhost`, `*.localhost`. */
export function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(h)) return privateAddress(h);
  return h === 'localhost' || h.endsWith('.localhost');
}

/** Code of the error a guarded call fails with when the name leads inside the network. */
export const PRIVATE_CODE = 'ERR_PRIVATE_ADDRESS';

/** dns.lookup that refuses a name resolving to any private address (all of them are checked, not only the first). */
const guardedLookup = ((host: string, opts: any, cb: any) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { ...opts, all: true }, (err, addrs: dns.LookupAddress[]) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some(a => privateAddress(a.address))) return cb(Object.assign(new Error(`${host} resolves to a private address`), { code: PRIVATE_CODE }));
    if (opts?.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
  });
}) as unknown as typeof dns.lookup;

export interface NodeFetchOpts { env?: NodeJS.ProcessEnv; insecure?: boolean; guard?: boolean }
// `insecure` here = every call of that fetch (tests); a GitLab connection asks it per call (`init.insecure`).

/** A fetch on node:http(s) (method, headers and a string body; no redirect followed): the environment's proxy, an
 *  unchecked certificate (`insecure`) and the private-address guard (`guard`) are options of its own Agents only. */
export function nodeFetch(o: NodeFetchOpts = {}): typeof fetch {
  const pe = o.env ? proxyEnv(o.env) : null;
  const common = { ...(pe ? { proxyEnv: pe } : {}), ...(o.guard ? { lookup: guardedLookup } : {}) };
  const agents = { 'https:': new https.Agent({ ...common, ...(o.insecure ? { rejectUnauthorized: false } : {}) } as https.AgentOptions), 'http:': new http.Agent(common as http.AgentOptions) };
  // `insecure` asked per call (`init.insecure`, a GitLab connection saved so): its own Agent, made on first use.
  let loose: https.Agent | null = null;
  return ((input: string | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input));
    const mod = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
    if (!mod) return reject(new TypeError(`unsupported protocol ${url.protocol}`));
    // An IP literal is never looked up: the guard checks it here.
    if (o.guard && privateHost(url.hostname)) return reject(Object.assign(new TypeError('fetch failed'), { cause: { code: PRIVATE_CODE } }));
    const body = typeof init.body === 'string' ? init.body : init.body == null ? null : undefined;
    if (body === undefined) return reject(new TypeError('proxyFetch: string bodies only'));
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (body !== null) headers['content-length'] = String(Buffer.byteLength(body));
    const agent = url.protocol === 'https:' && (init as { insecure?: boolean }).insecure
      ? (loose ??= new https.Agent({ ...common, rejectUnauthorized: false } as https.AgentOptions)) : agents[url.protocol as 'https:' | 'http:'];
    const req = mod.request(url, { method: init.method ?? 'GET', agent,
      headers, signal: init.signal ?? undefined }, res => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const status = res.statusCode ?? 502, empty = status === 204 || status === 304;
      if (empty) res.resume();
      resolve(new Response(empty ? null : Readable.toWeb(res) as ReadableStream, { status, headers }));
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  })) as typeof fetch;
}

/** A fetch through the environment's proxy; the global fetch when there is none. A standalone server's GitLab writes
 *  (PUT labels, POST issue, merge) go through it too. */
export function proxyFetch(env: NodeJS.ProcessEnv = process.env): typeof fetch {
  return proxyEnv(env) ? nodeFetch({ env }) : fetch;
}
