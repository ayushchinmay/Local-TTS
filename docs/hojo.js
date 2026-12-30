// Hojo V2 uses SentencePiece BPE. The regular pieces (IDs 271+) are sorted
// by decreasing merge score. Unseen code points fall back to their UTF-8 bytes.
export function tokenizer(vocab) {
  const index = new Map(vocab.map((piece, id) => [piece, id]));
  const utf8 = new TextEncoder();
  return text => {
    const normalized = ('text input: ' + text).normalize('NFKC').trim().replace(/\s+/gu, '▁');
    const pieces = [...('▁' + normalized)];
    // Each passage is short (at most 210 characters). Merge the best pair,
    // preferring its first occurrence on ties, as SentencePiece does.
    for (;;) {
      let at = -1, best = Infinity;
      for (let i = 0; i + 1 < pieces.length; i++) {
        const id = index.get(pieces[i] + pieces[i + 1]);
        if (id >= 271 && id < best) { best = id; at = i; }
      }
      if (at < 0) break;
      pieces.splice(at, 2, vocab[best]);
    }
    const ids = [5]; // <|im_end|> follows the reference
    for (const piece of pieces) {
      const id = index.get(piece);
      if (id >= 271) ids.push(id);
      else for (const byte of utf8.encode(piece)) ids.push(15 + byte);
    }
    ids.push(16384); // <|endofprompt|>
    return Int32Array.from(ids);
  };
}

export const HOP = 1920; // one 80 ms frame at 24 kHz
const SPEAKER = 256, LATENT = 64;

// The first 256 floats identify the speaker. The remaining rows are the
// reference audio's VAE means. They are sensitive, just like the recording.
export function packVoice(speaker, frames) {
  const data = new Float32Array(speaker.length + frames.length);
  data.set(speaker);
  data.set(frames, speaker.length);
  return new Uint8Array(data.buffer);
}

export function unpackVoice(bytes) {
  const message = 'This Hojo voice cannot be read. Train it again with your recording.';
  if (!bytes || bytes.byteLength % 4 || bytes.byteOffset % 4) throw new Error(message);
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const count = (data.length - SPEAKER) / LATENT;
  if (!Number.isInteger(count) || count < 1 || count > 250 || !data.every(Number.isFinite)) {
    throw new Error(message);
  }
  return { speaker: data.subarray(0, SPEAKER), frames: data.subarray(SPEAKER), count };
}

// Independent standard normals for the distilled diffusion head.
export function gaussian() {
  const noise = new Float32Array(LATENT);
  for (let i = 0; i < LATENT; i += 2) {
    const r = Math.sqrt(-2 * Math.log(1 - Math.random())), angle = Math.PI * 2 * Math.random();
    noise[i] = r * Math.cos(angle);
    noise[i + 1] = r * Math.sin(angle);
  }
  return noise;
}
