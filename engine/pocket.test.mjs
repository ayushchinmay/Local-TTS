import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTextPrompt } from '../docs/engine/pocket/text.js';
import { serve } from '../docs/worker-api.js';
import { part } from '../docs/model-files.js';
import { RATE } from '../docs/speech.js';

test('Pocket keeps expressive punctuation and separates unpunctuated paragraphs', () => {
  assert.equal(prepareTextPrompt('wait, really?! I thought so…', false, false).prompt,
    'Wait, really?! I thought so…');
  assert.equal(prepareTextPrompt('a quiet morning\n\nWe walked home', false, false).prompt,
    'A quiet morning. We walked home.');
});

test('the worker passes variation to every passage and stops without adding audio', async t => {
  globalThis.self = {};
  t.after(() => { delete globalThis.self; delete globalThis.postMessage; });
  const rendered = [], messages = [];
  const dispatch = data => self.onmessage({ data });
  serve({ render({ text, temperature, word, audio }) {
    rendered.push([text, temperature]);
    if (text === 'Stop here.') dispatch({ type: 'stop', run: 2 });
    word(text, 0, Infinity);
    audio(new Float32Array(1920).fill(0.1));
  } });
  async function speak(run, temperature, lines) {
    const reply = Promise.withResolvers();
    globalThis.postMessage = m => m.type === 'reply' ? reply.resolve(m) : messages.push(m);
    dispatch({ type: 'speak', id: run, run, speed: 1, language: 'en', temperature,
      phrases: lines.map((text, i) => ({ text, pause: i < lines.length - 1 ? 0.65 : 0 })) });
    assert.equal((await reply.promise).error, undefined);
  }
  await speak(1, 0.55, ['Wait!', 'Really?']);
  assert.deepEqual(messages.filter(m => m.type === 'audio').map(m => m.pcm.length), [1920, RATE * 0.65, 1920]);
  await speak(2, 0.3, ['Stop here.', 'Do not read.']);
  assert.ok(!messages.some(m => m.run === 2 && (m.type === 'audio' || m.type === 'word')));
  await speak(3, 0.15, ['Read again.']);
  assert.deepEqual(rendered, [['Wait!', 0.55], ['Really?', 0.55], ['Stop here.', 0.3], ['Read again.', 0.15]]);
  assert.equal(messages.at(-1).run, 3);
});

test('a corrupt cached model is replaced by verified bytes and reused without a second download', async t => {
  let stored = new Response('bad'), bytes = 0;
  const cache = {
    match: () => stored?.clone(),
    delete: () => { stored = null; },
    put: async (_, response) => { stored = response; },
  };
  globalThis.self = { caches: { open: async () => cache } };
  t.after(() => { delete globalThis.self; });
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://example.test/model.onnx');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    return new Response('abc');
  });
  const load = () => part('pocket-tts-en-v1', 'https://example.test/model.onnx', 3, n => { bytes += n; },
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const first = await load();
  assert.equal(new TextDecoder().decode(first), 'abc');
  assert.deepEqual(await load(), first);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(bytes, 6);
});
