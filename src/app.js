import {
  GUITAR_STRINGS,
  describeFrequency,
  detectPitch,
  midiToFrequency,
  nearestString,
} from './pitch.js';

/** Time-domain window handed to the detector. 4096 samples covers several
 *  periods of the low E string at any common sample rate. */
const FFT_SIZE = 4096;
/** How often the detector runs. Faster than this buys no accuracy. */
const ANALYSIS_INTERVAL_MS = 45;
/** Readings below this periodicity score are treated as noise. */
const MIN_CLARITY = 0.85;
/** Median window: long enough to reject outliers, short enough to feel live. */
const HISTORY_LENGTH = 5;
/** How long the last reading stays on screen after the string dies away. */
const HOLD_MS = 700;
/** Cents at either end of the meter. */
const METER_RANGE = 50;
const IN_TUNE_CENTS = 5;
const CLOSE_CENTS = 15;

const elements = {
  readout: document.getElementById('readout'),
  noteName: document.getElementById('note-name'),
  noteOctave: document.getElementById('note-octave'),
  meter: document.getElementById('meter'),
  meterScale: document.getElementById('meter-scale'),
  needle: document.getElementById('needle'),
  cents: document.getElementById('cents'),
  flat: document.getElementById('direction-flat'),
  sharp: document.getElementById('direction-sharp'),
  frequency: document.getElementById('frequency'),
  frequencyTarget: document.getElementById('frequency-target'),
  strings: document.getElementById('strings'),
  toggle: document.getElementById('toggle'),
  snap: document.getElementById('snap'),
  reference: document.getElementById('reference'),
  status: document.getElementById('status'),
};

const state = {
  audioContext: null,
  analyser: null,
  stream: null,
  samples: null,
  listening: false,
  frameId: null,
  lastAnalysis: 0,
  history: [],
  reading: null,
  readingAt: 0,
  needleCents: 0,
  meterWidth: 0,
};

/** Concert-A reference, clamped to the range the input allows. */
function referenceFrequency() {
  const value = Number(elements.reference.value);
  if (!Number.isFinite(value)) return 440;
  return Math.min(466, Math.max(415, value));
}

function buildScale() {
  const fragment = document.createDocumentFragment();
  for (let cents = -METER_RANGE; cents <= METER_RANGE; cents += 5) {
    const tick = document.createElement('span');
    tick.className = cents % 25 === 0 ? 'tick major' : 'tick';
    fragment.append(tick);
  }
  elements.meterScale.append(fragment);
}

const stringElements = new Map();

function buildStrings() {
  const a4 = referenceFrequency();
  const fragment = document.createDocumentFragment();
  for (const string of GUITAR_STRINGS) {
    const item = document.createElement('li');
    item.className = 'string';

    const label = document.createElement('span');
    label.className = 'string-label';
    label.textContent = string.label;

    const frequency = document.createElement('span');
    frequency.className = 'string-frequency';
    frequency.textContent = `${midiToFrequency(string.midi, a4).toFixed(1)} Hz`;

    item.append(label, frequency);
    fragment.append(item);
    stringElements.set(string.midi, { item, frequency });
  }
  elements.strings.append(fragment);
}

function refreshStringFrequencies() {
  const a4 = referenceFrequency();
  for (const string of GUITAR_STRINGS) {
    const entry = stringElements.get(string.midi);
    entry.frequency.textContent = `${midiToFrequency(string.midi, a4).toFixed(1)} Hz`;
  }
}

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.dataset.error = String(isError);
}

async function start() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('This browser will not share a microphone here. Serve the page over https:// or localhost.', true);
    return;
  }

  elements.toggle.disabled = true;
  setStatus('Waiting for microphone permission…');

  try {
    // The browser's voice-call processing chews up sustained tones, so ask
    // for the rawest capture the device will give us.
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (error) {
    elements.toggle.disabled = false;
    const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
    setStatus(
      denied
        ? 'Microphone access was blocked. Allow it in the browser and try again.'
        : `Could not open the microphone: ${error?.message ?? error}`,
      true,
    );
    return;
  }

  state.audioContext = new (window.AudioContext ?? window.webkitAudioContext)();
  await state.audioContext.resume();

  state.analyser = state.audioContext.createAnalyser();
  state.analyser.fftSize = FFT_SIZE;
  state.analyser.smoothingTimeConstant = 0;
  state.audioContext.createMediaStreamSource(state.stream).connect(state.analyser);
  state.samples = new Float32Array(state.analyser.fftSize);

  state.listening = true;
  state.history = [];
  elements.toggle.disabled = false;
  elements.toggle.textContent = 'Stop';
  elements.toggle.dataset.listening = 'true';
  setStatus('Listening. Play one string at a time.');

  state.lastAnalysis = 0;
  state.frameId = requestAnimationFrame(loop);
}

function stop() {
  state.listening = false;
  if (state.frameId !== null) cancelAnimationFrame(state.frameId);
  state.frameId = null;

  for (const track of state.stream?.getTracks() ?? []) track.stop();
  state.stream = null;

  state.audioContext?.close();
  state.audioContext = null;
  state.analyser = null;
  state.samples = null;
  state.history = [];
  state.reading = null;

  elements.toggle.textContent = 'Start tuning';
  elements.toggle.dataset.listening = 'false';
  setStatus('Stopped.');
  render();
}

function loop(timestamp) {
  if (!state.listening) return;

  if (timestamp - state.lastAnalysis >= ANALYSIS_INTERVAL_MS) {
    state.lastAnalysis = timestamp;
    analyse(timestamp);
  }
  render();
  state.frameId = requestAnimationFrame(loop);
}

function analyse(timestamp) {
  state.analyser.getFloatTimeDomainData(state.samples);

  const result = detectPitch(state.samples, state.audioContext.sampleRate);
  if (!result || result.clarity < MIN_CLARITY) {
    // Keep the last note briefly so the display does not flicker between plucks.
    if (timestamp - state.readingAt > HOLD_MS) {
      state.history = [];
      state.reading = null;
    }
    return;
  }

  state.history.push(result.frequency);
  if (state.history.length > HISTORY_LENGTH) state.history.shift();

  const frequency = median(state.history);
  const a4 = referenceFrequency();
  const target = elements.snap.checked ? nearestString(frequency, a4).midi : null;

  state.reading = describeFrequency(frequency, a4, target);
  state.readingAt = timestamp;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function render() {
  const reading = state.reading;

  if (!reading) {
    elements.readout.dataset.state = 'idle';
    elements.noteName.textContent = '—';
    elements.noteOctave.textContent = '';
    elements.cents.textContent = '–';
    elements.frequency.textContent = state.listening ? 'listening…' : '—';
    elements.frequencyTarget.textContent = '';
    elements.flat.classList.remove('active');
    elements.sharp.classList.remove('active');
    for (const { item } of stringElements.values()) item.classList.remove('active', 'tuned');
    // Nothing is driving the animation frame while idle, so centre it outright.
    moveNeedle(0, { immediate: true });
    elements.meter.setAttribute('aria-valuenow', '0');
    return;
  }

  const cents = reading.cents;
  const magnitude = Math.abs(cents);
  const tuningState = magnitude <= IN_TUNE_CENTS ? 'in-tune' : magnitude <= CLOSE_CENTS ? 'close' : 'off';

  elements.readout.dataset.state = tuningState;
  elements.noteName.textContent = reading.name;
  elements.noteOctave.textContent = String(reading.octave);
  elements.cents.textContent =
    tuningState === 'in-tune' && magnitude <= 1
      ? 'in tune'
      : `${cents > 0 ? '+' : ''}${cents.toFixed(1)}¢`;
  elements.frequency.textContent = `${reading.frequency.toFixed(1)} Hz`;
  elements.frequencyTarget.textContent = `${reading.targetFrequency.toFixed(1)} Hz`;

  elements.flat.classList.toggle('active', cents < -IN_TUNE_CENTS);
  elements.sharp.classList.toggle('active', cents > IN_TUNE_CENTS);

  for (const [midi, { item }] of stringElements) {
    const active = midi === reading.midi;
    item.classList.toggle('active', active && tuningState !== 'in-tune');
    item.classList.toggle('tuned', active && tuningState === 'in-tune');
  }

  moveNeedle(cents);
  elements.meter.setAttribute('aria-valuenow', cents.toFixed(1));
}

function moveNeedle(cents, { immediate = false } = {}) {
  const clamped = Math.max(-METER_RANGE, Math.min(METER_RANGE, cents));
  if (immediate) {
    state.needleCents = clamped;
  } else {
    // Ease towards the target so a wobbling reading does not jitter the needle.
    state.needleCents += (clamped - state.needleCents) * 0.35;
    if (Math.abs(clamped - state.needleCents) < 0.05) state.needleCents = clamped;
  }

  const halfWidth = (state.meterWidth || elements.meter.clientWidth) / 2;
  elements.needle.style.transform = `translateX(${(state.needleCents / METER_RANGE) * halfWidth}px)`;
}

function measureMeter() {
  state.meterWidth = elements.meter.clientWidth;
}

elements.toggle.addEventListener('click', () => {
  if (state.listening) stop();
  else start();
});

elements.reference.addEventListener('change', () => {
  elements.reference.value = String(referenceFrequency());
  refreshStringFrequencies();
  state.history = [];
  state.reading = null;
  render();
});

elements.snap.addEventListener('change', () => {
  state.history = [];
  state.reading = null;
  render();
});

window.addEventListener('resize', measureMeter);
window.addEventListener('pagehide', () => {
  if (state.listening) stop();
});

buildScale();
buildStrings();
measureMeter();
render();
