// Hojo-TTS-Light V2, one-step distilled checkpoint. All inference is local.
import { env, InferenceSession, Tensor } from './engine/ort/ort.wasm.min.js';
import { gaussian, HOP, packVoice, tokenizer, unpackVoice } from './hojo.js';
import { part } from './model-files.js';
import { progress, send, serve } from './worker-api.js';
import { RATE, limitSilence } from './speech.js';

const base = 'models/hojo/';
const floats = (data, dims) => new Tensor('float32', data, dims);
const zeros = dims => floats(new Float32Array(dims.reduce((a, b) => a * b, 1)), dims);
const size = parts => parts.reduce((n, [length]) => n + length, 0);
let sessions, states, tokenize, prompt, step, decoder, reference;

async function json(path) {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error('Could not load Hojo model information. Check your connection.');
  return response.json();
}

async function session(parts, update) {
  const bytes = new Uint8Array(size(parts));
  let offset = 0;
  const jobs = parts.map(([length, digest]) => {
    const at = offset;
    offset += length;
    return async () => {
      const url = base + digest.slice(0, 20) + '.bin';
      bytes.set(await part('hojo-light-v2', url, length, update, digest), at);
    };
  });
  const next = async () => { for (let job; (job = jobs.shift());) await job(); };
  await Promise.all([next(), next(), next()]);
  return InferenceSession.create(bytes, { executionProviders: ['wasm'], executionMode: 'sequential' });
}

async function load({ threads }) {
  env.wasm.wasmPaths = { mjs: new URL('./engine/ort/ort-wasm-simd-threaded.js', import.meta.url).href };
  env.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
  env.logLevel = 'error';
  ({ sessions, states } = await json('manifest.json'));
  tokenize = tokenizer(await json('tokens.json'));
  const update = progress(size(sessions.prompt) + size(sessions.step) + size(sessions.decoder));
  // Initialize one graph at a time to bound peak memory on phones.
  step = await session(sessions.step, update);
  decoder = await session(sessions.decoder, update);
  prompt = await session(sessions.prompt, update);
}

async function clone({ samples, rate }) {
  if (rate !== RATE || samples.length < RATE * 3 || samples.length > 20 * RATE) {
    throw new Error('Use 3 to 20 seconds of speech for Hojo.');
  }
  const encoder = await session(sessions.reference, progress(size(sessions.reference)));
  send('starting');
  const start = performance.now();
  try {
    const padded = new Float32Array(Math.ceil(samples.length / HOP) * HOP);
    padded.set(samples);
    const { speaker, frames } = await encoder.run({ samples: floats(padded, [1, padded.length]) });
    const voice = packVoice(speaker.data, frames.data);
    unpackVoice(voice); // check the embedding before saving it
    return { voice, warnings: 0, ms: performance.now() - start };
  } finally {
    await encoder.release();
  }
}

function voice({ bytes }) {
  const { speaker, frames, count } = unpackVoice(bytes);
  reference = { speaker: floats(speaker, [1, 256]), frames: floats(frames, [count, 64]) };
}

async function render({ text, audio, word, cancelled }) {
  const tokens = tokenize(text);
  const ids = new Tensor('int32', tokens, [tokens.length]);
  const { x, modulation } = await prompt.run({ ids, ...reference });
  let input = x, past = zeros([14, 4, 0, 128]), previous = zeros([1, 64]);
  const buffer = Object.fromEntries(states.map((shape, i) => ['state_in_' + i, zeros(shape)]));
  const trim = limitSilence();
  word(text, 0, Infinity);
  // Limit runaways, including short prompts that fail to emit a stop.
  const budget = Math.min(750, 75 + 8 * tokens.length);
  let lastYield = performance.now();
  for (let frame = 0; frame < budget && !cancelled(); frame++) {
    const out = await step.run({ x: input, past, previous, noise: floats(gaussian(), [1, 64]), modulation });
    const wave = await decoder.run({ latent: out.latent, ...buffer });
    if (!wave.pcm.data.every(Number.isFinite)) throw new Error('Hojo returned invalid audio. Try a shorter sentence.');
    const pcm = trim(wave.pcm.data);
    if (pcm.length) audio(pcm);
    if (out.stop.data[1] >= 0.3) return;
    input = out.embeddings;
    past = out.present;
    previous = out.scaled;
    for (let i = 0; i < states.length; i++) buffer['state_in_' + i] = wave['state_out_' + i];
    // Let Stop through even when WASM resolves each operation synchronously.
    if (performance.now() - lastYield > 60) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  if (!cancelled()) throw new Error('Hojo reached its speech limit. Try breaking the passage into shorter sentences.');
}

serve({ load, clone, voice, render });
