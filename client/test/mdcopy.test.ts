import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { copyText } from '../src/mdcopy.ts';

const md = new MarkdownIt({ html: false, breaks: true });
/** Clipboard texts of the blocks renderMarkdown gives a button: fences, code blocks and outer quotes, in order. */
function texts(src: string): string[] {
  const lines = src.split(/\r?\n/), out: string[] = [];
  let quotes = 0;
  for (const t of md.parse(src, {})) {
    if (t.type === 'blockquote_open' && quotes++ === 0) out.push(copyText(t, lines));
    else if (t.type === 'blockquote_close') quotes--;
    else if (t.type === 'fence' || t.type === 'code_block') out.push(copyText(t, lines));
  }
  return out;
}

test('code block: its content as written, without the language nor the fences, last newline dropped', () => {
  assert.deepEqual(texts('Voici :\n```ts\nconst a = 1; // x\n  if (a) f();\n```\nfin'), ['const a = 1; // x\n  if (a) f();']);
  assert.deepEqual(texts('    indented();\n    code();'), ['indented();\ncode();']);
});

test('quote: its lines without one level of `>`, lazy lines and inner quotes kept', () => {
  assert.deepEqual(texts('> Première ligne\n> **gras** et `code`\n>\n> Second paragraphe'), ['Première ligne\n**gras** et `code`\n\nSecond paragraphe']);
  assert.deepEqual(texts('>sans espace\nligne paresseuse'), ['sans espace\nligne paresseuse']);
  assert.deepEqual(texts('> dehors\n> > dedans'), ['dehors\n> dedans']);
  assert.deepEqual(texts('- item\n  > cité dans une liste'), ['cité dans une liste']);
});

test('quote holding a code block: one text for the quote, one for the block', () => {
  assert.deepEqual(texts('> avant\n> ```\n> x = 1\n> ```'), ['avant\n```\nx = 1\n```', 'x = 1']);
});
