import { RATE } from './speech.js';

// Keep the export and any unscheduled speech in the same compact WAV format.
// Only the next few seconds need full-size Web Audio buffers.
function encode(samples) {
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    pcm.setInt16(i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  }
  return pcm;
}

function wav(pieces, rate) {
  const bytes = pieces.reduce((sum, p) => sum + p.byteLength, 0);
  const view = new DataView(new ArrayBuffer(44));
  const tag = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); tag(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, bytes, true);
  return new Blob([view, ...pieces], { type: 'audio/wav' });
}

export const recordingWav = (samples, rate) => wav([encode(samples)], rate);

export class Player {
  constructor(context, expected) {
    this.c = context;
    this.expected = expected;
    this.began = performance.now();
    this.pieces = [];
    this.nodes = new Set();
    this.samples = this.next = this.scheduled = this.at = this.floor = 0;
    this.paused = this.playing = this.finished = false;
  }

  get made() { return this.samples / RATE; }
  get starved() { return this.playing && !this.finished && this.at <= this.c.currentTime; }

  push(samples) {
    if (!samples.length) return;
    this.pieces.push(encode(samples));
    this.samples += samples.length;
    if (!this.playing) {
      const took = (performance.now() - this.began) / 1000;
      const speed = this.made / Math.max(took, 0.05);
      const left = Math.max(0, this.expected - this.made);
      // A slow device should still start within a few seconds of generated audio.
      if (this.made < Math.min(3, 0.35 + left * Math.max(0, 1.1 - speed))) return;
    }
    this.pump();
  }

  finish() {
    const file = wav(this.pieces, RATE);
    this.finished = true;
    // The download now owns its own copy. Release scheduled audio as we go.
    this.pieces.fill(null, 0, this.next);
    this.pump();
    return file;
  }

  pump() {
    if (this.paused) return;
    // If playback overtakes generation, build a short lead again. Otherwise
    // slow devices can alternate tiny fragments of speech with gaps.
    if (this.starved && this.samples - this.scheduled < 2 * RATE) return;
    this.playing = true;
    while (this.next < this.pieces.length && this.at < this.c.currentTime + 8) {
      const pcm = this.pieces[this.next];
      if (this.finished) this.pieces[this.next] = null;
      this.next++;
      const buffer = this.c.createBuffer(1, pcm.byteLength / 2, RATE);
      const values = buffer.getChannelData(0);
      for (let i = 0; i < values.length; i++) values[i] = pcm.getInt16(2 * i, true) / 32767;
      const node = this.c.createBufferSource();
      node.buffer = buffer;
      node.connect(this.c.destination);
      if (this.at <= this.c.currentTime) {
        this.floor = this.scheduled / RATE;
        this.at = this.c.currentTime + 0.08;
      }
      node.start(this.at);
      this.at += buffer.duration;
      this.scheduled += buffer.length;
      this.nodes.add(node);
      // Audio must keep refilling even when a background tab stops drawing frames.
      node.onended = () => {
        this.nodes.delete(node);
        this.pump();
      };
    }
  }

  position() {
    const remaining = Math.max(0, this.at - this.c.currentTime);
    return Math.max(this.floor, this.scheduled / RATE - remaining);
  }

  togglePause() {
    this.paused = !this.paused;
    if (this.paused) this.c.suspend();
    else {
      this.c.resume();
      if (this.playing || this.finished) this.pump();
    }
  }

  over() { return this.finished && this.next === this.pieces.length && !this.nodes.size; }

  stop() {
    for (const node of this.nodes) {
      node.onended = null;
      node.stop();
    }
    this.nodes.clear();
  }
}
