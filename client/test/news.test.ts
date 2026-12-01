import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cmpVersion, itemCount, newsSince, parseNews, servedNews, upTo } from '../src/news.ts';

const md = `# What's new
<!-- comment
## 9.9.9 ignored -->
## 0.1.6

### Quoi de neuf | What's new
fr: Le bandeau dit ce qu’elle apporte.
en: The banner tells what it brings,
before you reload.

## 0.1.5 · 2026-11-24
### Premiers pas | First steps
fr: Un guide.
en: A guide.
### Board | Board
fr: Colonnes.
en: Columns.
`;

test('parseNews: versions newest first, bilingual items, continuation lines, comments skipped', () => {
  const n = parseNews(md);
  assert.deepEqual(n.map(r => [r.version, r.date, r.items.length]), [['0.1.6', undefined, 1], ['0.1.5', '2026-11-24', 2]]);
  assert.deepEqual(n[0].items[0], { title: { fr: 'Quoi de neuf', en: "What's new" },
    text: { fr: 'Le bandeau dit ce qu’elle apporte.', en: 'The banner tells what it brings, before you reload.' } });
});

test('parseNews: a broken entry fails (the build stops)', () => {
  for (const bad of ['## 0.1\n', '### A | B\nfr: x\nen: y\n', '## 0.1.5\n### A | B\nfr: x\n', '## 0.1.5\nloose text\n',
    '## 0.1.5\n### A | B\nloose\n', '## 0.1.5\n## 0.1.6\n', '## 0.1.5\n### no bar\n'])
    assert.throws(() => parseNews(bad), /docs\/news\.md:\d+/, JSON.stringify(bad));
});

test('the repo\'s docs/news.md parses', () => {
  const n = parseNews(readFileSync(new URL('../../docs/news.md', import.meta.url), 'utf8'));
  assert.ok(n.length > 0 && n.every(r => r.items.length > 0));
});

test('cmpVersion / upTo: the npm package lists nothing newer than its own version', () => {
  assert.equal(cmpVersion('0.1.10', '0.1.9'), 1);
  assert.equal(cmpVersion('0.1.5', '0.1.5'), 0);
  assert.deepEqual(upTo(parseNews(md), '0.1.5').map(r => r.version), ['0.1.5']);
});

test('newsSince: only the served items the running front lacks, counted', () => {
  const all = parseNews(md), old = all.slice(1);
  const fresh = newsSince(old, all);
  assert.deepEqual(fresh.map(r => r.version), ['0.1.6']);
  assert.equal(itemCount(fresh), 1);
  // A deploy that adds an item to the same version: only that one is new.
  const more = structuredClone(all); more[0].items.push({ title: { fr: 'Autre', en: 'Other' }, text: { fr: 'x', en: 'y' } });
  assert.deepEqual(newsSince(all, more).flatMap(r => r.items.map(i => i.title.en)), ['Other']);
  assert.deepEqual(newsSince(all, all), []);
});

test('servedNews: null for an older version.json or a malformed one', () => {
  const news = parseNews(md);
  assert.equal(servedNews({ build: 'a1b2c3d4e5f6' })?.version, undefined);
  assert.equal(servedNews(null), null);
  assert.equal(servedNews({ build: 'x', version: '0.1', news }), null);
  assert.equal(servedNews({ build: 'x', version: '0.1.6', news: [{ version: '0.1.6', items: [{ title: { fr: 'a' } }] }] }), null);
  assert.deepEqual(servedNews({ build: 'x', version: '0.1.6', news }), { version: '0.1.6', news });
});
