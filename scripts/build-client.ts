// `npm run build:client`: bundles the app and the service worker into client/dist, copies the static files and writes
// version.json. Also the preview origin's files into client/dist-preview (sw.js, __viewer/index.html, __viewer/viewer.js;
// sources client/preview/, deployed to the preview distribution, which adds its own config.json). Build id = hash of what the page runs (app.js, style.css, index.html): a deploy that leaves the front
// unchanged keeps the id, so open tabs are only told to reload when there is something new (client/src/version.ts).
import { buildSync } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseNews, upTo, cmpVersion, type AppInfo } from '../client/src/news.ts';

const client = fileURLToPath(new URL('../client/', import.meta.url)), dist = `${client}dist/`, distPreview = `${client}dist-preview/`;
const PLACEHOLDER = '__briefling_build_id__'; // never a valid id (client/test/version.test.ts): an unreplaced one stays silent
const common = { bundle: true, target: 'es2022', minify: true, logLevel: 'warning' } as const;
// « What's new » (client/src/news.ts): docs/news.md, parsed (a broken entry fails the build). The npm package
// (scripts/build-npm.ts sets BRIEFLING_RELEASE) says its own version and only the news up to it; the team hub's deploy
// says the newest listed version (the next npm one, items already on main) with the build date and short commit.
const release = process.env.BRIEFLING_RELEASE;
const npmVersion: string = JSON.parse(readFileSync(new URL('../packaging/npm/package.json', import.meta.url), 'utf8')).version;
const allNews = parseNews(readFileSync(new URL('../docs/news.md', import.meta.url), 'utf8'));
const news = release ? upTo(allNews, release) : allNews;
const top = news[0]?.version;
const commit = (() => { try { return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: client, encoding: 'utf8' }).trim() } catch { return undefined } })();
const appInfo: AppInfo = release ? { version: release }
  : { version: top && cmpVersion(top, npmVersion) > 0 ? top : npmVersion, at: new Date().toISOString(), ...(commit ? { commit } : {}) };
// Date and commit are written in after the build id is hashed: a deploy that leaves the front unchanged keeps its id.
const AT = '__briefling_built_at__', COMMIT = '__briefling_commit__';
const appDefine = { ...appInfo, ...(appInfo.at ? { at: AT } : {}), ...(appInfo.commit ? { commit: COMMIT } : {}) };

rmSync(dist, { recursive: true, force: true, maxRetries: 5 }); // retries: ENOTEMPTY seen on bind-mounted folders
// Voice channel microphone worklet (client/preview/voice.ts loads it with audioWorklet.addModule: a same-origin file, the
// CSP refuses a blob URL). Not in the service worker's shell; its URL carries its hash so a deploy is a new URL.
buildSync({ ...common, entryPoints: [`${client}preview/voice-worklet.ts`], format: 'iife', outfile: `${dist}voice-worklet.js` });
const workletUrl = `/voice-worklet.js?v=${createHash('sha256').update(readFileSync(`${dist}voice-worklet.js`)).digest('hex').slice(0, 12)}`;
// Worker revision (notification tap trace, client/src/notiftrace.ts): the hash of its sources, known to both bundles,
// so the trace shows whether the worker that handled a tap is the one this app expects.
const swRev = createHash('sha256').update(['sw.ts', 'push.ts', 'notiftrace.ts'].map(f => readFileSync(`${client}src/${f}`, 'utf8')).join('\0')).digest('hex').slice(0, 8);
buildSync({ ...common, entryPoints: [`${client}src/main.ts`], format: 'esm', outfile: `${dist}app.js`,
  define: { __APP__: JSON.stringify(appDefine), __NEWS__: JSON.stringify(news), __BUILD__: JSON.stringify(PLACEHOLDER), __VOICE_WORKLET__: JSON.stringify(workletUrl), __SW_REV__: JSON.stringify(swRev) } });
buildSync({ ...common, entryPoints: [`${client}src/sw.ts`], format: 'iife', outfile: `${dist}sw.js`, define: { __SW_REV__: JSON.stringify(swRev) } });
// File by file, not cpSync: its native directory copy fails with EACCES on bind-mounted folders (agent containers).
mkdirSync(`${dist}icons`);
for (const f of ['index.html', 'style.css', 'favicon.svg', 'manifest.webmanifest', ...readdirSync(`${client}icons`).map(n => `icons/${n}`)]) copyFileSync(`${client}${f}`, `${dist}${f}`);

const app = readFileSync(`${dist}app.js`, 'utf8');
if (!app.includes(PLACEHOLDER)) throw new Error('build id placeholder missing from app.js (__BUILD__ no longer used?)');
const hash = createHash('sha256');
for (const part of [app, readFileSync(`${dist}style.css`), readFileSync(`${dist}index.html`)]) hash.update(part);
const build = hash.digest('hex').slice(0, 12);
writeFileSync(`${dist}app.js`, app.replaceAll(PLACEHOLDER, build).replaceAll(AT, appInfo.at ?? '').replaceAll(COMMIT, appInfo.commit ?? ''));
// The served front's version and news: an open tab tells what the new one brings before the reload (newsview.ts).
writeFileSync(`${dist}version.json`, JSON.stringify({ build, version: appInfo.version, news }));
// Preview origin: never shares a file with the app (its own origin, its own service worker).
rmSync(distPreview, { recursive: true, force: true, maxRetries: 5 });
buildSync({ ...common, entryPoints: [`${client}preview/sw.ts`], format: 'iife', outfile: `${distPreview}sw.js` });
buildSync({ ...common, entryPoints: [`${client}preview/viewer.ts`], format: 'iife', outfile: `${distPreview}__viewer/viewer.js` });
buildSync({ ...common, entryPoints: [`${client}preview/visit.ts`], format: 'iife', outfile: `${distPreview}__viewer/visit.js` });
// viewer.js is served without Cache-Control (index.html and sw.js are no-cache): Safari kept an old one by heuristic
// caching, deploys did not reach the iPhone. Its URL carries the hash of its content, so a new build is a new URL.
const viewerTag = 'src="/__viewer/viewer.js"', viewerHtml = readFileSync(`${client}preview/index.html`, 'utf8');
if (!viewerHtml.includes(viewerTag)) throw new Error(`${viewerTag} missing from client/preview/index.html`);
const viewerId = createHash('sha256').update(readFileSync(`${distPreview}__viewer/viewer.js`)).digest('hex').slice(0, 12);
copyFileSync(`${client}preview/viewer.css`, `${distPreview}__viewer/viewer.css`);
const cssTag = 'href="/__viewer/viewer.css"';
if (!viewerHtml.includes(cssTag)) throw new Error(`${cssTag} missing from client/preview/index.html`);
const cssId = createHash('sha256').update(readFileSync(`${client}preview/viewer.css`)).digest('hex').slice(0, 12);
writeFileSync(`${distPreview}__viewer/index.html`, viewerHtml.replace(viewerTag, `src="/__viewer/viewer.js?v=${viewerId}"`)
  .replace(cssTag, `href="/__viewer/viewer.css?v=${cssId}"`));
// Visitor page (protocol/preview.ts « Visitor link »): same cache-busting.
const visitTag = 'src="/__viewer/visit.js"', visitHtml = readFileSync(`${client}preview/visit.html`, 'utf8');
if (!visitHtml.includes(visitTag) || !visitHtml.includes(cssTag)) throw new Error(`${visitTag} or ${cssTag} missing from client/preview/visit.html`);
const visitId = createHash('sha256').update(readFileSync(`${distPreview}__viewer/visit.js`)).digest('hex').slice(0, 12);
writeFileSync(`${distPreview}__viewer/visit.html`, visitHtml.replace(visitTag, `src="/__viewer/visit.js?v=${visitId}"`)
  .replace(cssTag, `href="/__viewer/viewer.css?v=${cssId}"`));
// Agents' HTML documents (client/preview/docframe.ts): its loader is inlined, because the page's CSP allows inline
// scripts only (no 'self': the sandboxed page must not load the preview origin's files).
const docLoader = buildSync({ ...common, entryPoints: [`${client}preview/doc.ts`], format: 'iife', write: false }).outputFiles[0].text.trim();
const docMark = '/*DOC_LOADER*/', docHtml = readFileSync(`${client}preview/doc.html`, 'utf8');
if (!docHtml.includes(docMark)) throw new Error(`${docMark} missing from client/preview/doc.html`);
if (/<\/script|<!--/i.test(docLoader)) throw new Error('client/preview/doc.ts: the bundle cannot be inlined in a <script>');
writeFileSync(`${distPreview}__viewer/doc.html`, docHtml.replace(docMark, () => docLoader));
console.log(`client build ${build} (briefling ${appInfo.version}${appInfo.commit ? ` · ${appInfo.commit}` : ''})`);
