// Each model gets its own worker and implements load, clone, voice and render.
// Both models feed the same 24 kHz playback, timing and export path.
import { RATE, Tempo } from './speech.js';

export const send = (type, data = {}, transfer = []) => postMessage({ type, ...data }, transfer);

export function progress(total) {
  let loaded = 0, said = 0;
  return (n) => {
    loaded += n;
    if (Date.now() - said > 100 || loaded === total) { said = Date.now(); send('progress', { loaded, total }); }
  };
}

export function serve({ load, clone, voice, render, stop }) {
  let stopped = -1, queue = Promise.resolve();
  async function speak({ run, phrases, speed, language, temperature }) {
    const began = performance.now();
    const cancelled = () => run <= stopped;
    for (const { text, pause } of phrases) {
      if (cancelled()) break;
      send('sentence', { run });
      const tempo = new Tempo(speed);
      let quiet = 0;
      const audio = (samples, last = false) => {
        if (cancelled()) return;
        const pcm = tempo.push(samples, last);
        if (!pcm.length) return;
        for (let i = pcm.length - 1; i >= 0; i--) {
          if (Math.abs(pcm[i]) > 0.004) { quiet = pcm.length - i - 1; break; }
          if (!i) quiet += pcm.length;
        }
        send('audio', { run, pcm }, [pcm.buffer]);
      };
      const word = (word, start, end) => {
        if (!cancelled()) send('word', { run, word, start: start / speed, end: end / speed });
      };
      await render({ text, language, temperature, audio, word, cancelled });
      if (cancelled()) break;
      audio(new Float32Array(), true);
      // Some engines include silence after the last word. Top it up only if needed.
      const missing = Math.round(RATE * pause / speed) - quiet;
      if (missing > 0) send('audio', { run, pcm: new Float32Array(missing) });
    }
    return { ms: performance.now() - began };
  }

  const requests = { load, clone, voice, speak };
  self.onmessage = ({ data: { type, id, ...args } }) => {
    if (type === 'stop') {
      stopped = Math.max(stopped, args.run);
      stop?.();
      return;
    }
    queue = queue.then(() => requests[type](args)).then(
      (result) => send('reply', { id, result }),
      (error) => send('reply', { id, error: error?.message || String(error) }));
  };
}
