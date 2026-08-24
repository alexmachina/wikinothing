import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectPitch,
  describeFrequency,
  frequencyToMidi,
  midiToFrequency,
  nearestString,
  GUITAR_STRINGS,
} from '../src/pitch.js';

const SAMPLE_RATE = 44100;

/**
 * Synthesise something closer to a plucked string than a sine: a fundamental
 * with decaying harmonics, a little noise, and a random phase per partial.
 */
function pluck(frequency, {
  length = 4096,
  sampleRate = SAMPLE_RATE,
  partials = 6,
  amplitude = 0.5,
  noise = 0,
  fundamentalGain = 1,
} = {}) {
  const buffer = new Float32Array(length);
  const phases = Array.from({ length: partials }, (_, k) => (k * 1.7) % (2 * Math.PI));
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (let k = 1; k <= partials; k++) {
      const gain = (k === 1 ? fundamentalGain : 1) / k;
      sample += gain * Math.sin(2 * Math.PI * frequency * k * (i / sampleRate) + phases[k - 1]);
    }
    if (noise > 0) sample += noise * (Math.random() * 2 - 1);
    buffer[i] = amplitude * sample * 0.5;
  }
  return buffer;
}

test('detects each open string within a cent', () => {
  for (const string of GUITAR_STRINGS) {
    const expected = midiToFrequency(string.midi);
    const result = detectPitch(pluck(expected), SAMPLE_RATE);
    assert.ok(result, `no pitch detected for string ${string.label}`);
    const cents = 1200 * Math.log2(result.frequency / expected);
    assert.ok(
      Math.abs(cents) < 1,
      `string ${string.label}: expected ${expected.toFixed(2)} Hz, got ${result.frequency.toFixed(2)} Hz (${cents.toFixed(2)} cents off)`,
    );
  }
});

test('tracks a detuned string rather than snapping to the nearest note', () => {
  const target = midiToFrequency(40); // low E
  for (const offsetCents of [-40, -12, 12, 40]) {
    const detuned = target * Math.pow(2, offsetCents / 1200);
    const result = detectPitch(pluck(detuned), SAMPLE_RATE);
    assert.ok(result, `no pitch detected at ${offsetCents} cents`);
    const measured = describeFrequency(result.frequency);
    assert.equal(measured.midi, 40);
    assert.ok(
      Math.abs(measured.cents - offsetCents) < 2,
      `expected ~${offsetCents} cents, got ${measured.cents.toFixed(2)}`,
    );
  }
});

test('stays on the fundamental when it is weaker than its harmonics', () => {
  const expected = midiToFrequency(40);
  // A pickup near the bridge can leave the fundamental well below the 2nd
  // harmonic; plain autocorrelation reports the octave here.
  const result = detectPitch(pluck(expected, { fundamentalGain: 0.25 }), SAMPLE_RATE);
  assert.ok(result);
  const cents = 1200 * Math.log2(result.frequency / expected);
  assert.ok(Math.abs(cents) < 10, `octave error: got ${result.frequency.toFixed(2)} Hz`);
});

test('survives a noisy signal', () => {
  const expected = midiToFrequency(50); // D3
  const result = detectPitch(pluck(expected, { noise: 0.15 }), SAMPLE_RATE);
  assert.ok(result);
  const cents = 1200 * Math.log2(result.frequency / expected);
  assert.ok(Math.abs(cents) < 10, `got ${result.frequency.toFixed(2)} Hz (${cents.toFixed(2)} cents)`);
});

test('works at a 48 kHz sample rate', () => {
  const expected = midiToFrequency(64); // high E
  const buffer = pluck(expected, { sampleRate: 48000 });
  const result = detectPitch(buffer, 48000);
  assert.ok(result);
  assert.ok(Math.abs(1200 * Math.log2(result.frequency / expected)) < 2);
});

test('reports nothing for silence and for noise alone', () => {
  assert.equal(detectPitch(new Float32Array(4096), SAMPLE_RATE), null);

  const quiet = pluck(110, { amplitude: 0.005 });
  assert.equal(detectPitch(quiet, SAMPLE_RATE), null, 'signal below the RMS gate should be ignored');

  const noise = new Float32Array(4096);
  for (let i = 0; i < noise.length; i++) noise[i] = (Math.random() * 2 - 1) * 0.5;
  const result = detectPitch(noise, SAMPLE_RATE);
  if (result) {
    assert.ok(result.clarity < 0.9, `white noise reported clarity ${result.clarity.toFixed(2)}`);
  }
});

test('note maths round-trips', () => {
  assert.equal(midiToFrequency(69), 440);
  assert.equal(frequencyToMidi(440), 69);
  assert.ok(Math.abs(midiToFrequency(40) - 82.41) < 0.01);

  const a = describeFrequency(440);
  assert.equal(a.name, 'A');
  assert.equal(a.octave, 4);
  assert.ok(Math.abs(a.cents) < 1e-9);

  const sharp = describeFrequency(440 * Math.pow(2, 25 / 1200));
  assert.equal(sharp.midi, 69);
  assert.ok(Math.abs(sharp.cents - 25) < 1e-6);
});

test('honours a shifted concert-A reference', () => {
  const a415 = describeFrequency(415, 415);
  assert.equal(a415.name, 'A');
  assert.equal(a415.octave, 4);
  assert.ok(Math.abs(a415.cents) < 1e-9);
  // 440 Hz sits 101.3 cents above A415, so it reads as a barely sharp A#4.
  const shifted = describeFrequency(440, 415);
  assert.equal(shifted.name, 'A#');
  assert.ok(Math.abs(shifted.cents - 1.3) < 0.5, `got ${shifted.cents.toFixed(2)} cents`);
});

test('pins the comparison to a chosen string when asked', () => {
  // Halfway between B3 and C4 reads as B3 when the B string is selected.
  const frequency = midiToFrequency(59.5);
  assert.equal(describeFrequency(frequency).midi, 60);
  const pinned = describeFrequency(frequency, 440, 59);
  assert.equal(pinned.midi, 59);
  assert.ok(Math.abs(pinned.cents - 50) < 1e-6);
});

test('finds the nearest open string', () => {
  assert.equal(nearestString(midiToFrequency(40)).label, 'E');
  assert.equal(nearestString(midiToFrequency(44.4)).label, 'A');
  assert.equal(nearestString(midiToFrequency(64)).label, 'e');
});
