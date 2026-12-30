// Kyutai Pocket TTS, English. This worker only requests fixed public assets.
// Text, prompts, microphone samples and voice embeddings stay in this tab.
import { env } from './engine/pocket/ort.wasm.min.js';
import { PocketTTS } from './engine/pocket/tts.js';
import { part } from './model-files.js';
import { progress, send, serve } from './worker-api.js';
import { RATE, limitSilence } from './speech.js';

const base = 'https://huggingface.co/thewh1teagle/pocket-tts-onnx/resolve/110f5251188e9407b4f724acdd8b0dfd0b20692a/en/';
const files = {
  'assets.json': [1654421, '82db670c52c35d0dd9440339af0a02269b8e19f9531c97673b0f2244d37a9b23'],
  'model.onnx': [176992315, '010c6701d007277e6b37440b909de098200802fddbe70f74e890763b5dd43745'],
  'encoder.onnx': [39183564, '89451a17187f589bb00d6b127e4bb82d99849d31472abd62c5546acd78df0246'],
};
function file(name, onBytes) {
  const [size, sha256] = files[name];
  return part('pocket-tts-en-v1', base + name, size, onBytes, sha256);
}

let tts, speaker;
async function load({ threads }) {
  env.wasm.wasmPaths = { mjs: new URL('./engine/pocket/ort-wasm-simd-threaded.js', import.meta.url).href };
  env.wasm.numThreads = self.crossOriginIsolated ? Math.min(2, threads) : 1;
  env.logLevel = 'error';
  const update = progress(files['assets.json'][0] + files['model.onnx'][0]);
  const assets = JSON.parse(new TextDecoder().decode(await file('assets.json', update)));
  const model = await file('model.onnx', update);
  send('starting');
  tts = await PocketTTS.create(model, assets);
  if (tts.sampleRate !== RATE) throw new Error('Unexpected Pocket TTS audio format.');
}

async function clone({ samples, rate }) {
  if (rate !== RATE) throw new Error('Pocket TTS expects a 24 kHz recording.');
  if (!tts.canClone) {
    const bytes = await file('encoder.onnx', progress(files['encoder.onnx'][0]));
    send('starting');
    await tts.loadEncoder(bytes);
  }
  const start = performance.now();
  const embedding = await tts.cloneVoice(samples);
  return { voice: new Uint8Array(embedding.buffer, embedding.byteOffset, embedding.byteLength),
    warnings: 0, ms: performance.now() - start };
}

async function voice({ name, bytes }) {
  const selected = bytes ? new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) : name;
  if (bytes && (!selected.length || selected.length % tts.config.model_dim || !selected.every(Number.isFinite))) {
    throw new Error('This Pocket TTS voice is damaged. Train it again with your recording.');
  }
  await tts.prepareVoice(selected);
  speaker = selected;
}

async function render({ text, temperature, audio, word, cancelled }) {
  // Pocket has no word timestamps. Highlight this passage as a unit.
  word(text, 0, Infinity);
  const trim = limitSilence();
  let lastYield = performance.now();
  for await (const frame of tts.stream({ text, voice: speaker, temperature })) {
    if (cancelled()) break;
    const pcm = trim(frame);
    if (pcm.length) audio(pcm);
    // WASM can chain promises indefinitely. Yield so a Stop message is handled.
    if (performance.now() - lastYield > 60) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
}

serve({ load, clone, voice, render });
