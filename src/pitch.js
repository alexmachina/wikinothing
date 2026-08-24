/**
 * Pitch detection and note math for the tuner.
 *
 * Detection uses the McLeod Pitch Method (MPM): a normalised square
 * difference function plus key-maximum picking. Compared with plain
 * autocorrelation it is far less prone to the octave errors that plucked
 * strings provoke, because a rich harmonic does not out-score the
 * fundamental once the function is normalised.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Standard tuning, low to high, as MIDI note numbers. */
export const GUITAR_STRINGS = [
  { label: 'E', midi: 40 },
  { label: 'A', midi: 45 },
  { label: 'D', midi: 50 },
  { label: 'G', midi: 55 },
  { label: 'B', midi: 59 },
  { label: 'e', midi: 64 },
];

export const DEFAULT_OPTIONS = {
  /** Below open low E (82.4 Hz) with room for a dropped tuning. */
  minFrequency: 60,
  /** Comfortably above the 24th fret of the high E (1319 Hz). */
  maxFrequency: 1400,
  /** Fraction of the strongest key maximum a candidate must reach. */
  clarityThreshold: 0.9,
  /** Signals quieter than this are treated as silence. */
  rmsThreshold: 0.01,
};

/**
 * Estimate the fundamental frequency of a buffer of audio samples.
 *
 * @param {Float32Array|number[]} buffer time-domain samples in [-1, 1]
 * @param {number} sampleRate samples per second
 * @param {object} [options] see DEFAULT_OPTIONS
 * @returns {{frequency: number, clarity: number, rms: number}|null}
 *   null when the buffer is too quiet or has no periodic content.
 */
export function detectPitch(buffer, sampleRate, options = {}) {
  const { minFrequency, maxFrequency, clarityThreshold, rmsThreshold } = {
    ...DEFAULT_OPTIONS,
    ...options,
  };

  const n = buffer.length;
  if (n < 4) return null;

  // Remove DC offset, which otherwise inflates the correlation at every lag.
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buffer[i];
  mean /= n;

  const x = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const v = buffer[i] - mean;
    x[i] = v;
    energy += v * v;
  }

  const rms = Math.sqrt(energy / n);
  if (rms < rmsThreshold) return null;

  const minTau = Math.max(2, Math.floor(sampleRate / maxFrequency));
  const maxTau = Math.min(n - 2, Math.ceil(sampleRate / minFrequency));
  if (maxTau - minTau < 2) return null;

  // Normalised square difference function over the lags we care about.
  const nsdf = new Float32Array(maxTau + 2);
  for (let tau = minTau; tau <= maxTau; tau++) {
    let correlation = 0;
    let squares = 0;
    for (let i = 0, end = n - tau; i < end; i++) {
      const a = x[i];
      const b = x[i + tau];
      correlation += a * b;
      squares += a * a + b * b;
    }
    nsdf[tau] = squares > 0 ? (2 * correlation) / squares : 0;
  }

  const peak = pickKeyMaximum(nsdf, minTau, maxTau, clarityThreshold);
  if (!peak) return null;

  const frequency = sampleRate / peak.tau;
  if (frequency < minFrequency || frequency > maxFrequency) return null;

  return { frequency, clarity: Math.min(1, Math.max(0, peak.value)), rms };
}

/**
 * Choose the lag of the fundamental: the first key maximum that comes within
 * `threshold` of the strongest one. Taking the first rather than the largest
 * is what keeps the estimate on the fundamental instead of an octave up.
 */
function pickKeyMaximum(nsdf, minTau, maxTau, threshold) {
  const maxima = [];
  let tau = minTau;

  // Skip the descending flank of the zero-lag peak.
  while (tau <= maxTau && nsdf[tau] > 0) tau++;

  while (tau <= maxTau) {
    while (tau <= maxTau && nsdf[tau] <= 0) tau++;
    let bestTau = tau;
    let bestValue = -Infinity;
    while (tau <= maxTau && nsdf[tau] > 0) {
      if (nsdf[tau] > bestValue) {
        bestValue = nsdf[tau];
        bestTau = tau;
      }
      tau++;
    }
    if (bestValue > -Infinity) maxima.push({ tau: bestTau, value: bestValue });
  }

  if (maxima.length === 0) return null;

  let strongest = 0;
  for (const m of maxima) if (m.value > strongest) strongest = m.value;
  if (strongest <= 0) return null;

  const cutoff = strongest * threshold;
  const chosen = maxima.find((m) => m.value >= cutoff);
  if (!chosen) return null;

  return refinePeak(nsdf, chosen.tau, minTau, maxTau);
}

/** Sub-sample peak position via parabolic interpolation of the neighbours. */
function refinePeak(nsdf, tau, minTau, maxTau) {
  if (tau <= minTau || tau >= maxTau) return { tau, value: nsdf[tau] };

  const y1 = nsdf[tau - 1];
  const y2 = nsdf[tau];
  const y3 = nsdf[tau + 1];
  const denominator = y1 - 2 * y2 + y3;
  if (denominator === 0) return { tau, value: y2 };

  let offset = (0.5 * (y1 - y3)) / denominator;
  if (!Number.isFinite(offset) || Math.abs(offset) > 1) offset = 0;

  return { tau: tau + offset, value: y2 - 0.25 * (y1 - y3) * offset };
}

/** Frequency of a MIDI note number for the given concert-A reference. */
export function midiToFrequency(midi, a4 = 440) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** Fractional MIDI note number of a frequency. */
export function frequencyToMidi(frequency, a4 = 440) {
  return 69 + 12 * Math.log2(frequency / a4);
}

/**
 * Describe a frequency as the nearest note plus its deviation in cents.
 *
 * @param {number} frequency
 * @param {number} [a4] concert-A reference in Hz
 * @param {number|null} [targetMidi] pin the comparison to this note instead of
 *   the nearest one (used when tuning to a chosen string)
 */
export function describeFrequency(frequency, a4 = 440, targetMidi = null) {
  const exact = frequencyToMidi(frequency, a4);
  const midi = targetMidi ?? Math.round(exact);
  const targetFrequency = midiToFrequency(midi, a4);
  return {
    frequency,
    midi,
    name: NOTE_NAMES[((midi % 12) + 12) % 12],
    octave: Math.floor(midi / 12) - 1,
    cents: (exact - midi) * 100,
    targetFrequency,
  };
}

/** The open string nearest to a frequency, by distance in semitones. */
export function nearestString(frequency, a4 = 440) {
  const exact = frequencyToMidi(frequency, a4);
  let best = GUITAR_STRINGS[0];
  let bestDistance = Infinity;
  for (const string of GUITAR_STRINGS) {
    const distance = Math.abs(exact - string.midi);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = string;
    }
  }
  return best;
}
