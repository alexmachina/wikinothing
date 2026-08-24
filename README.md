> am I landing anywhere, or am I just moving?

# Guitar Tuner

A chromatic guitar tuner that runs entirely in the browser. No build step, no
dependencies, no network calls — the audio never leaves the page.

## Running it

Microphones are only available on `https://` or `localhost`, so open the page
through a local server rather than as a `file://` URL:

```sh
npm start          # or: python3 -m http.server 8080
```

Then visit <http://localhost:8080>, press **Start tuning**, and play one string
at a time.

## What it shows

- **The note** you are playing, with the octave.
- **A cents meter** spanning ±50 cents. The needle, note and readout turn amber
  within 15 cents and green within 5.
- **Detected and target frequency**, so you can see how far the string has drifted.
- **The six open strings** of standard tuning, with the one you are playing lit up.

Two options sit under the meter:

- **Snap to the nearest open string** pins the reading to the nearest of E A D G B e.
  Leave it on for ordinary tuning; turn it off for a fully chromatic readout when
  working on alternate tunings or capoed strings.
- **A4 reference** accepts 415–466 Hz for playing alongside an ensemble that is
  not at A=440.

## How the detection works

`src/pitch.js` implements the [McLeod Pitch Method][mpm]: it computes a
normalised square difference function over the lags that correspond to guitar
frequencies (60–1400 Hz), collects the key maxima, and takes the *first* one
that comes within 90% of the strongest. Picking the first rather than the
largest is what keeps the estimate on the fundamental — a plucked low E often
has a second harmonic louder than its fundamental, which is exactly the case
that sends plain autocorrelation an octave high. A parabolic fit around the
chosen peak gives sub-sample precision, which is what makes single-cent
resolution possible at 82 Hz.

`src/app.js` wires that to the microphone: 4096-sample windows from an
`AnalyserNode`, analysed every 45 ms, with a 5-reading median filter to steady
the needle and a short hold so the display does not blink out between plucks.
Browser echo cancellation, noise suppression and auto gain are all switched off
in the capture constraints — they are tuned for speech and mangle sustained
tones.

[mpm]: http://www.cs.otago.ac.nz/tartini/papers/A_Smarter_Way_to_Find_Pitch.pdf

## Tests

```sh
npm test
```

The suite runs the detector against synthesised plucks: every open string, a
range of detunings, a signal whose fundamental is quieter than its harmonics,
noisy input, 48 kHz audio, and silence.

## Layout

```
index.html      markup
styles.css      styling
src/pitch.js    pitch detection and note maths (no browser APIs)
src/app.js      microphone capture, smoothing, rendering
test/           tests for src/pitch.js
```
