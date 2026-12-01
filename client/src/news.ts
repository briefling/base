// « What's new » (docs/news.md): the user-facing list of features, one section per version, each item in French and
// English. scripts/build-client.ts parses the file with `parseNews`, compiles it into app.js (the running front's own
// list) and writes it to /version.json (the served one). The update pill counts the served items the running front
// does not have (`newsSince`), so a deploy between two npm versions still tells what it brings. DOM-free: the build
// script and the tests import it. The dialogs are client/src/newsview.ts.

export interface NewsItem { title: { fr: string; en: string }; text: { fr: string; en: string } }
export interface NewsRelease { version: string; date?: string; items: NewsItem[] }
/** What the build adds next to the list: the version on screen, the build date and commit (absent in local dev). */
export interface AppInfo { version: string; at?: string; commit?: string }

const SEMVER = /^\d+\.\d+\.\d+$/;
/** -1, 0, 1 like a sort comparator, on x.y.z only. */
export function cmpVersion(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * docs/news.md to releases, newest first. Format: `## x.y.z` (optionally `· YYYY-MM-DD`), then items
 * `### Titre FR | English title` followed by `fr:` and `en:` lines (a line that starts with neither continues the
 * previous one). HTML comments and the `#` heading are ignored. Throws on anything else, so a broken entry fails the
 * build instead of shipping half a release.
 */
export function parseNews(md: string): NewsRelease[] {
  const out: NewsRelease[] = [];
  let item: (NewsItem & { line: number }) | null = null, last: 'fr' | 'en' | null = null;
  const lines = md.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, '')).split('\n');
  const close = () => {
    if (!item) return;
    if (!item.text.fr || !item.text.en) throw new Error(`docs/news.md:${item.line}: « ${item.title.fr} » needs a fr: and an en: line`);
    out[out.length - 1].items.push({ title: item.title, text: item.text });
    item = null; last = null;
  };
  lines.forEach((raw, i) => {
    const line = raw.trim(), n = i + 1;
    if (!line || /^# /.test(line)) return;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^## +(\S+)(?: *· *(\d{4}-\d\d-\d\d))? *$/))) {
      close();
      if (!SEMVER.test(m[1])) throw new Error(`docs/news.md:${n}: version « ${m[1]} » is not x.y.z`);
      if (out.length && cmpVersion(m[1], out[out.length - 1].version) >= 0) throw new Error(`docs/news.md:${n}: versions go newest first`);
      out.push({ version: m[1], ...(m[2] ? { date: m[2] } : {}), items: [] });
      return;
    }
    if ((m = line.match(/^### +(.+?) *\| *(.+)$/))) {
      close();
      if (!out.length) throw new Error(`docs/news.md:${n}: an item before any ## version`);
      item = { title: { fr: m[1], en: m[2] }, text: { fr: '', en: '' }, line: n };
      return;
    }
    if (!item) throw new Error(`docs/news.md:${n}: text outside an item (### Titre | Title)`);
    if ((m = line.match(/^(fr|en): *(.*)$/))) { last = m[1] as 'fr' | 'en'; item.text[last] = m[2]; return; }
    if (!last) throw new Error(`docs/news.md:${n}: start the text with fr: or en:`);
    item.text[last] += ` ${line}`;
  });
  close();
  return out;
}

/** The releases a front built for npm version `release` shows: none newer than it (written for the next one). */
export const upTo = (news: NewsRelease[], release: string) => news.filter(r => cmpVersion(r.version, release) <= 0);

const key = (r: NewsRelease, i: NewsItem) => `${r.version}\0${i.title.fr}`;
/** The served items the running front does not have, by release (newest first, empty releases dropped). */
export function newsSince(running: NewsRelease[], served: NewsRelease[]): NewsRelease[] {
  const have = new Set(running.flatMap(r => r.items.map(i => key(r, i))));
  return served.map(r => ({ ...r, items: r.items.filter(i => !have.has(key(r, i))) })).filter(r => r.items.length);
}

/** The served /version.json's news and version, null when absent or malformed (an older front, local dev). */
export function servedNews(body: unknown): { version: string; news: NewsRelease[] } | null {
  const b = body as { version?: unknown; news?: unknown } | null;
  if (typeof b?.version !== 'string' || !SEMVER.test(b.version) || !Array.isArray(b.news)) return null;
  const str = (x: unknown) => typeof x === 'string' && x.length > 0;
  const ok = b.news.every((r: any) => r && str(r.version) && Array.isArray(r.items) && r.items.every((i: any) =>
    i && str(i.title?.fr) && str(i.title?.en) && str(i.text?.fr) && str(i.text?.en)));
  return ok ? { version: b.version, news: b.news as NewsRelease[] } : null;
}

export const itemCount = (news: NewsRelease[]) => news.reduce((n, r) => n + r.items.length, 0);
