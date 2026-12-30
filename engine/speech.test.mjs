import test from 'node:test';
import assert from 'node:assert/strict';
import { RATE, Tempo, phrasesOf, limitSilence } from '../docs/speech.js';

test('short sentences share context, line breaks remain deliberate', () => {
  assert.deepEqual(phrasesOf('Wait! Is that $2.50? Yes.\nLook.\n\nLook.', 'en'), [
    { text: 'Wait! Is that $2.50? Yes.', pause: 0.42 },
    { text: 'Look.', pause: 0.65 },
    { text: 'Look.', pause: 0 },
  ]);
  assert.deepEqual(phrasesOf(' \n … ? ', 'en'), []);
});

test('long passages break at clauses and preserve every word', () => {
  const text = 'The quick brown fox jumps over the lazy dog, '.repeat(18) + 'and rests.';
  const phrases = phrasesOf(text, 'en');
  assert.ok(phrases.every(p => p.text.length <= 210));
  assert.ok(phrases[0].text.endsWith(','));
  assert.equal(phrases.map(p => p.text).join(' '), text);
  const long = '말'.repeat(300);
  const ko = phrasesOf(long, 'ko');
  assert.ok(ko.every(p => p.text.length <= 105));
  assert.equal(ko.map(p => p.text).join(''), long);
});

test('a 3,033-word document keeps every word, paragraph break and the last sentence', () => {
  const sentence = 'We walked down the hill and finally reached the sea.';
  const paragraphs = Array(101).fill([sentence, sentence, sentence].join(' '));
  const document = [...paragraphs, 'We arrived home.'].join('\r\n\r\n');
  const words = document.split(/\s+/);
  assert.equal(words.length, 3033);
  const passages = phrasesOf(document, 'en');
  assert.deepEqual(passages.flatMap(p => p.text.split(/\s+/)), words);
  assert.ok(passages.every(p => p.text.length <= 210));
  assert.equal(passages.filter(p => p.pause === 0.65).length, 101);
  assert.equal(passages.at(-1).pause, 0);
});

test('a reference with long silences leaves room for breaths, including across frames', () => {
  const trim = limitSilence();
  const silence = new Float32Array(RATE);
  const sound = new Float32Array(1920).fill(0.12);
  assert.equal(trim(silence).length, RATE * 0.1);
  assert.deepEqual(trim(sound), sound);
  assert.equal(trim(silence).length, RATE * 0.48);
  assert.equal(trim(silence).length, 0);
  const end = new Float32Array(1920);
  end.set(sound.subarray(0, 480), 1440);
  assert.deepEqual(trim(end), sound.subarray(0, 480));
});

const tone = Float32Array.from({ length: RATE * 2 }, (_, i) => Math.sin(i * 2 * Math.PI * 200 / RATE));
for (const speed of [0.85, 0.95, 1, 1.05, 1.15]) {
  test('speech at ' + speed + 'x keeps frequency and scales duration across uneven chunks', () => {
    const tempo = new Tempo(speed);
    const result = [];
    for (let i = 0; i < tone.length; i += 1439) result.push(...tempo.push(tone.subarray(i, i + 1439)));
    result.push(...tempo.push(new Float32Array(), true));
    if (speed === 1) assert.deepEqual(Float32Array.from(result), tone);
    assert.ok(Math.abs(result.length - tone.length / speed) < RATE * 0.02);
    assert.ok(result.every(Number.isFinite));
    const cycles = result.filter((v, i) => v >= 0 && result[i - 1] < 0).length;
    assert.ok(Math.abs(cycles / result.length * RATE - 200) < 1);
  });
}
