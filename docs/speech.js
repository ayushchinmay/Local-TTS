export const RATE = 24000;

// Cloned voices can copy long stretches of room tone from the reference. Keep quiet
// onsets and breaths. Explicit line and paragraph pauses are added afterwards.
export function limitSilence() {
  let spoken = false, quiet = 0;
  return (pcm) => {
    let written = 0;
    for (let i = 0; i < pcm.length; i += RATE / 100) {
      const block = pcm.subarray(i, i + RATE / 100); // 10 ms
      let power = 0;
      for (const value of block) power += value * value;
      if (power < 0.002 ** 2 * block.length) {
        quiet += block.length;
        if (quiet > RATE * (spoken ? 0.48 : 0.10)) continue;
      } else {
        spoken = true;
        quiet = 0;
      }
      pcm.set(block, written);
      written += block.length;
    }
    return pcm.subarray(0, written);
  };
}

// Keep a question and answer in the same request. Give paragraph breaks
// more room than a comma or a forced length cut.
export function phrasesOf(text, language) {
  // NeuTTS caps each request at 30 seconds. Allow extra time for CJK scripts.
  const limit = language === 'zh' ? 80 : language === 'ko' ? 105 : 210;
  const joiner = language === 'zh' ? '' : ' ';
  const segmenter = Intl.Segmenter && new Intl.Segmenter(language, { granularity: 'sentence' });
  const phrases = [];
  const add = (s, pause) => {
    if (/[\p{L}\p{N}]/u.test(s)) phrases.push({ text: s.trim(), pause });
  };
  const gap = (s) => /(?:…|\.{3})["'”’)]*$/.test(s) ? 0.42 : /[!?！？]["'”’)]*$/.test(s) ? 0.31 : 0.23;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      if (phrases.length) phrases.at(-1).pause = 0.65;
      continue;
    }
    const sentences = segmenter
      ? Array.from(segmenter.segment(line), ({ segment }) => segment)
      : line.split(/(?<=[.!?…])\s+/);
    let group = '';
    for (let s of sentences) {
      s = s.trim();
      if (group && group.length + s.length + joiner.length > limit) {
        add(group, gap(group));
        group = '';
      }
      while (s.length > limit) {
        const head = s.slice(0, limit);
        const clause = Math.max(...[', ', '; ', ': ', ' — ', '，', '；', '：'].map(mark => head.lastIndexOf(mark)));
        let cut = clause >= limit / 3 ? clause + 1 : head.lastIndexOf(' ');
        if (cut <= 0) cut = limit;
        // Avoid splitting a surrogate pair on the hard length limit.
        if (/[\uD800-\uDBFF]/.test(s[cut - 1])) cut--;
        add(s.slice(0, cut), 0.12);
        s = s.slice(cut).trimStart();
      }
      group = group ? group + joiner + s : s;
    }
    add(group, 0.42);
  }
  if (phrases.length) phrases.at(-1).pause = 0;
  return phrases;
}

// Streaming WSOLA (waveform similarity overlap-add) for small changes of
// speaking rate. Advance in 30 ms steps, aligning each join to the waveform
// within 10 ms. Keep pitch, playback and the exported WAV in the same domain.
const HOP = 720, OVERLAP = 360, SEARCH = 240;

function align(input, target, tail) {
  if (!tail) return 0;
  const end = Math.min(target + SEARCH, input.length - OVERLAP);
  let best = Math.min(target, end), score = -Infinity;
  for (let i = Math.max(0, target - SEARCH); i <= end; i += 2) {
    let dot = 0, power = 1e-9;
    for (let j = 0; j < OVERLAP; j += 3) {
      const a = input[i + j], b = tail[j];
      dot += a * b;
      power += a * a + b * b;
    }
    const similarity = 2 * dot / power - 0.04 * Math.abs(i - target) / SEARCH;
    if (similarity > score) { score = similarity; best = i; }
  }
  return Math.max(0, best);
}

export class Tempo {
  constructor(speed) {
    this.speed = speed;
    this.input = new Float32Array();
    this.next = 0;
  }
  push(pcm, last = false) {
    if (this.speed === 1) return pcm;
    const input = new Float32Array(this.input.length + pcm.length);
    input.set(this.input);
    input.set(pcm, this.input.length);
    const output = new Float32Array(Math.ceil(input.length / this.speed) + HOP);
    let written = 0;
    for (;;) {
      const final = this.next + SEARCH + HOP + OVERLAP > input.length;
      if (final && !last) break;
      const at = align(input, Math.round(this.next), this.tail);
      const length = final ? input.length - at : HOP;
      output.set(input.subarray(at, at + length), written);
      if (this.tail) {
        for (let j = 0; j < Math.min(length, OVERLAP); j++) {
          const mix = j / OVERLAP;
          output[written + j] = this.tail[j] * (1 - mix) + input[at + j] * mix;
        }
      }
      written += length;
      if (final) break;
      this.tail = input.slice(at + HOP, at + HOP + OVERLAP);
      this.next += HOP * this.speed;
    }
    const drop = Math.max(0, Math.floor(this.next) - SEARCH);
    this.input = input.slice(drop);
    this.next -= drop;
    return output.slice(0, written);
  }
}
