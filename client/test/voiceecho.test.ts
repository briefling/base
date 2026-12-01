import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voiceEcho } from '../src/voiceecho.ts';

test('voice echo: the gateway format, straight or typographic quotes, with or without the variation selector', () => {
  assert.equal(voiceEcho('🎙️ "hello once"'), 'hello once');
  assert.equal(voiceEcho('🎙️  "J\'ai choisi un fichier.\nLe profil ne se met pas à jour."\n'), 'J\'ai choisi un fichier.\nLe profil ne se met pas à jour.');
  assert.equal(voiceEcho('🎙️ “Bonjour à tous”'), 'Bonjour à tous');
  assert.equal(voiceEcho('🎙️ « Bonjour »'), 'Bonjour');
  assert.equal(voiceEcho('\u{1F399} "sans sélecteur"'), 'sans sélecteur');
  assert.equal(voiceEcho('🎙️"collé"'), 'collé');
  assert.equal(voiceEcho('🎙️ "il a dit "ok" puis rien"'), 'il a dit "ok" puis rien');
});

test('voice echo: anything else stays a normal message', () => {
  assert.equal(voiceEcho('🎙️ "hello" et la suite de ma réponse'), null, 'text after the quote');
  assert.equal(voiceEcho('🎙️ "hello"\n\nVoici ma réponse.'), null, 'paragraph after the quote');
  assert.equal(voiceEcho('Avant 🎙️ "hello"'), null, 'text before the emoji');
  assert.equal(voiceEcho('"hello"'), null, 'no emoji');
  assert.equal(voiceEcho('🎙️ hello'), null, 'no quotes');
  assert.equal(voiceEcho('🎙️ "hello'), null, 'unclosed quote');
  assert.equal(voiceEcho('🎙️ “hello"'), null, 'mismatched quotes');
  assert.equal(voiceEcho('🎙️ ""'), null, 'empty quote');
  assert.equal(voiceEcho('🎙️ Speech-to-Text activé'), null);
});
