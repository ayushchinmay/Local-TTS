// Owns the WebAssembly engine: downloads and keeps the model, and answers the page's requests.
import createNeuTTS from './engine/neutts-web.js';
import { part } from './model-files.js';
import { progress, send, serve } from './worker-api.js';

const CACHE = 'neutts-mini-1-v1';
const pending = new Map();
let m, heap, nextId = 1, output, manifest;

// ---- the model's files: in parts, so a phone that loses its connection repeats 8 MB and not 50 ----

async function file(name, onBytes) {
  const { size, parts } = manifest.files[name];
  const whole = new Uint8Array(size);
  let at = 0;
  const jobs = parts.map((p) => ({ url: `models/${p.name}`, size: p.size, at: (at += p.size) - p.size }));
  const next = async () => { for (let j; (j = jobs.shift());) whole.set(await part(CACHE, j.url, j.size, onBytes), j.at); };
  await Promise.all([next(), next(), next()]);
  return whole;
}

// ---- the engine ----

// Some phones refuse to set aside a gigabyte of address space, so ask for less until one agrees.
function memory() {
  for (const mb of [1024, 768, 512]) {
    try { return new WebAssembly.Memory({ initial: 4096, maximum: mb * 16, shared: true }); } catch { /* next */ }
  }
  throw new Error("This device doesn't have enough free memory. Close other tabs and apps, then try again.");
}

function call(name, ...args) {
  const id = nextId++, strings = [];
  const raw = args.map((a) => {
    if (typeof a !== 'string') return a;
    strings.push(m.stringToNewUTF8(a));
    return strings.at(-1);
  });
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  promise.id = id;
  m[`_nw_${name}`](id, ...raw);
  strings.forEach((p) => m._free(p));
  return promise;
}

async function load({ threads }) {
  if (!manifest) {
    const response = await fetch('models/manifest.json', { cache: 'no-cache' }).catch(() => null);
    if (!response?.ok) throw new Error("The model's files can't be reached. Check your connection and try again.");
    manifest = await response.json();
  }
  const names = Object.keys(manifest.files), total = names.reduce((n, f) => n + manifest.files[f].size, 0);
  const onBytes = progress(total);
  const [backbone, decoder] = await Promise.all([file('backbone', onBytes), file('decoder', onBytes)]);
  await file('encoder', onBytes);   // only kept for now: it is read when a voice is made

  send('starting');
  heap ??= memory();
  m ??= await createNeuTTS({
    wasmMemory: heap,
    poolSize: threads + 5,
    onDone(id, status, error, warnings, ms) {
      const message = error ? m.UTF8ToString(error) : '';
      if (error) m._free(error);
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (status) reject(new Error(message)); else resolve({ warnings, ms });
    },
    onAudio(id, ptr, n) {
      const pcm = new Float32Array(n);
      pcm.set(new Float32Array(heap.buffer, ptr, n));
      m._free(ptr);
      output?.audio(pcm);
    },
    onWord(id, index, text, start, end) {
      const word = m.UTF8ToString(text);
      m._free(text);
      output?.word(word, start, end);
    },
  });
  m.FS.writeFile('/backbone.gguf', backbone);
  m.FS.writeFile('/decoder.gguf', decoder);
  const { ms } = await call('open', '/backbone.gguf', '/decoder.gguf', '/data', threads);
  m.FS.unlink('/backbone.gguf');   // the engine has its own copy
  m.FS.unlink('/decoder.gguf');
  return { ms };
}

async function clone({ samples, rate, transcript, language }) {
  m.FS.writeFile('/encoder.gguf', await file('encoder', () => {}));
  try {
    const ptr = m._malloc(samples.length * 4);
    new Float32Array(heap.buffer, ptr, samples.length).set(samples);
    const made = await call('clone', '/encoder.gguf', ptr, samples.length, rate, transcript, language, '/new.mtv');
    return { ...made, voice: m.FS.readFile('/new.mtv') };
  } finally {
    m.FS.unlink('/encoder.gguf');
  }
}

async function voice({ bytes, transcript, language }) {
  m.FS.writeFile('/voice.mtv', bytes);
  return call('voice', '/voice.mtv', transcript, language);
}

async function render(phrase) {
  output = phrase;
  try {
    await call('speak', phrase.text, phrase.language, 0);
  } finally {
    output = null;
  }
}

serve({ load, clone, voice, render, stop: () => m?._nw_stop(nextId) });
