import test from 'node:test';
import assert from 'node:assert/strict';
import { Player, recordingWav } from '../docs/player.js';
import { RATE } from '../docs/speech.js';

// Run the Web Audio schedule to completion without a speaker or real-time waits.
class AudioClock {
  currentTime = 0;
  queued = new Set();
  started = [];
  createBuffer(channels, length, rate) {
    assert.equal(channels, 1);
    assert.equal(rate, RATE);
    const data = new Float32Array(length);
    return { length, duration: length / rate, getChannelData: () => data };
  }
  createBufferSource() {
    const node = {
      connect() {},
      start: at => {
        node.end = at + node.buffer.duration;
        this.started.push(at);
        this.queued.add(node);
      },
      stop: () => this.queued.delete(node),
    };
    return node;
  }
  suspend() { this.paused = true; }
  resume() { this.paused = false; }
  advance(seconds) {
    if (this.paused) return;
    this.currentTime += seconds;
    for (const node of this.queued) {
      if (node.end <= this.currentTime) {
        this.queued.delete(node);
        node.onended();
      }
    }
  }
}

test('a twenty-minute reading queues seconds of audio and exports the full WAV even while paused', async () => {
  const clock = new AudioClock(), player = new Player(clock, 1200);
  const second = new Float32Array(RATE).fill(0.25);
  for (let i = 0; i < 20; i++) player.push(second);
  assert.ok(clock.queued.size > 0 && clock.queued.size <= 9);
  clock.advance(3.5);
  const position = player.position();
  assert.ok(position > 3 && position < 3.5);
  player.togglePause();
  clock.advance(15);
  for (let i = 20; i < 1200; i++) player.push(second);
  player.push(Float32Array.of(-1, 0, 1));
  const wav = player.finish();
  assert.equal(player.position(), position);
  assert.equal(player.over(), false);
  assert.equal(wav.size, 44 + 2 * (1200 * RATE + 3));
  const header = new DataView(await wav.slice(0, 44).arrayBuffer());
  assert.equal(header.getUint32(4, true), wav.size - 8);
  assert.equal(header.getUint32(24, true), RATE);
  assert.equal(header.getUint32(40, true), wav.size - 44);
  const tail = new DataView(await wav.slice(-6).arrayBuffer());
  assert.deepEqual([0, 2, 4].map(i => tail.getInt16(i, true)), [-32767, 0, 32767]);
  player.togglePause();
  while (clock.currentTime < 1202 && !player.over()) {
    clock.advance(0.5);
    assert.ok(clock.queued.size <= 9);
  }
  assert.equal(player.over(), true);
  assert.equal(player.position(), player.made);
  assert.equal(clock.started.length, 1201);
  assert.ok(clock.started.every((at, i) => Math.abs(at - clock.started[0] - i) < 1e-6));
});

test('pause before the first samples, resume after generation, and stop cleanly', () => {
  const clock = new AudioClock(), player = new Player(clock, 90);
  player.togglePause();
  player.push(new Float32Array(RATE));
  player.finish();
  assert.equal(clock.queued.size, 0);
  assert.equal(player.over(), false);
  player.togglePause();
  assert.equal(clock.queued.size, 1);
  player.stop();
  assert.equal(clock.queued.size, 0);
});

test('slow generation starts with bounded buffering and excludes underruns from the clock', () => {
  const clock = new AudioClock(), player = new Player(clock, 1200);
  player.began -= 10000;
  for (let i = 0; i < 3; i++) player.push(new Float32Array(RATE));
  clock.advance(20);
  assert.equal(player.position(), 3);
  player.push(new Float32Array(RATE));
  assert.equal(player.position(), 3);
  player.finish();
  clock.advance(2);
  assert.equal(player.position(), 4);
  assert.ok(player.over());
});

test('after running dry, the reader rebuilds a lead and flushes the final short fragment', () => {
  const clock = new AudioClock(), player = new Player(clock, 90);
  player.push(new Float32Array(3 * RATE));
  clock.advance(4);
  assert.ok(player.starved);
  const frame = new Float32Array(1920);
  for (let i = 0; i < 24; i++) {
    player.push(frame);
    clock.advance(0.1);
  }
  assert.equal(clock.queued.size, 0);
  assert.equal(player.position(), 3);
  player.push(frame);
  assert.equal(clock.queued.size, 25);
  assert.ok(!player.starved);
  clock.advance(3);
  player.push(frame);
  assert.ok(player.starved);
  player.finish();
  assert.equal(clock.queued.size, 1);
  clock.advance(1);
  assert.ok(player.over());
  assert.equal(player.position(), 5.08);
});

test('recording preview keeps the input sample rate and clips out-of-range samples', async () => {
  const wave = recordingWav(Float32Array.of(-2, 2), 48000);
  assert.equal(wave.type, 'audio/wav');
  const view = new DataView(await wave.arrayBuffer());
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getInt16(44, true), -32767);
  assert.equal(view.getInt16(46, true), 32767);
});
