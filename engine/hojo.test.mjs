import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { tokenizer, packVoice, unpackVoice } from '../docs/hojo.js';
import { phrasesOf } from '../docs/speech.js';

const root = new URL('../docs/models/hojo/', import.meta.url);
const read = name => readFileSync(new URL(name, root));
const encode = tokenizer(JSON.parse(read('tokens.json')));

test('matches Hojo SentencePiece reference IDs including normalization and byte fallback', () => {
  const prompt = [5, 5078, 310, 8791, 11492];
  for (const [text, tokens] of [
    ['Would you like some tea?', [8635, 303, 375, 533, 539, 10359, 10402]],
    ['你好！今天天气很好。', [3985, 10445, 11449, 1054, 10126, 3424, 10382]],
    ['Ready? Let’s try it.', [1860, 5190, 10402, 1926, 13610, 10363, 1642, 329, 10380]],
    ['Hello  😊', [7026, 10356, 255, 174, 167, 153]],
  ]) assert.deepEqual([...encode(text)], [...prompt, ...tokens, 16384]);
});

test('Mandarin passages keep their characters and have a bounded length', () => {
  const input = '今天早上，天还没有亮，我们就到了火车站。'.repeat(10);
  const parts = phrasesOf(input, 'zh');
  assert.ok(parts.length > 1 && parts.every(p => p.text.length <= 80));
  assert.equal(parts.map(p => p.text).join(''), input);
});

test('voice data survives a round trip and corrupt values are rejected', () => {
  const speaker = new Float32Array(256).fill(0.125);
  const frames = new Float32Array(64 * 50).fill(-2);
  assert.deepEqual(unpackVoice(packVoice(speaker, frames)), { speaker, frames, count: 50 });
  frames[3] = NaN;
  assert.throws(() => unpackVoice(packVoice(speaker, frames)), /Hojo voice/);
  assert.throws(() => unpackVoice(new Uint8Array(513)), /Hojo voice/);
  for (const name of ['amelia', 'oscar']) {
    const voice = unpackVoice(read('../../voices/' + name + '.hojo'));
    assert.ok(voice.count >= 38 && voice.count <= 100);
  }
});

test('Hojo model parts match the manifest, checksums and 8 MB limit', () => {
  const { sessions, states } = JSON.parse(read('manifest.json'));
  assert.deepEqual(Object.keys(sessions).sort(), ['decoder', 'prompt', 'reference', 'step']);
  assert.equal(states.length, 18);
  const names = new Set();
  for (const parts of Object.values(sessions)) {
    assert.ok(parts.length);
    for (const [length, digest] of parts) {
      const name = digest.slice(0, 20) + '.bin';
      const bytes = read(name);
      names.add(name);
      assert.ok(bytes.length === length && length <= 8_000_000);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), digest);
    }
  }
  assert.deepEqual(names, new Set(readdirSync(root).filter(n => n.endsWith('.bin'))));
});
