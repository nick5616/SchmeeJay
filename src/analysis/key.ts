// Musical key detection: a chromagram over the whole track, correlated with
// Krumhansl-Kessler key profiles. Also key names and Camelot codes for display.
import { fft } from './fft';
import { filterInPlace } from './biquad';

export interface MusicalKey {
  /** Pitch class of the tonic, 0 = C. */
  tonic: number;
  mode: 'major' | 'minor';
  /** Correlation of the best match, -1..1. Low values mean an unclear key. */
  confidence: number;
}

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];

const FRAME = 8192;
/** Lowest and highest notes counted, as MIDI numbers (A1 to A6). */
const LOW_NOTE = 33;
const HIGH_NOTE = 93;

/** 12-bin chromagram (C first), normalized to sum 1. */
export function chromagram(mono: Float32Array, sampleRate: number): Float64Array {
  // Bring the rate down to about 11 kHz; key only needs notes below 2 kHz.
  const factor = Math.max(1, Math.floor(sampleRate / 11025));
  const filtered = factor > 1 ? filterInPlace(mono.slice(), 'lowpass', sampleRate / factor / 2.5, sampleRate) : mono;
  const rate = sampleRate / factor;
  const n = Math.floor(filtered.length / factor);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = filtered[i * factor];

  const window = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  const binHz = rate / FRAME;
  // For each note, the FFT bins within a quarter tone of it.
  const ranges: [number, number][] = [];
  for (let m = LOW_NOTE; m <= HIGH_NOTE; m++) {
    const f = 440 * 2 ** ((m - 69) / 12);
    const lo = Math.max(1, Math.ceil((f * 2 ** (-0.5 / 12)) / binHz));
    const hi = Math.min(FRAME / 2 - 1, Math.floor((f * 2 ** (0.5 / 12)) / binHz));
    ranges.push([lo, Math.max(lo, hi)]);
  }

  const chroma = new Float64Array(12);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  const notes = new Float64Array(ranges.length);
  for (let start = 0; start + FRAME <= n; start += FRAME / 2) {
    let energy = 0;
    for (let i = 0; i < FRAME; i++) {
      const v = x[start + i];
      energy += v * v;
      re[i] = v * window[i];
      im[i] = 0;
    }
    if (energy / FRAME < 1e-7) continue; // silence
    fft(re, im);
    let total = 0;
    for (let k = 0; k < ranges.length; k++) {
      const [lo, hi] = ranges[k];
      let peak = 0;
      for (let b = lo; b <= hi; b++) peak = Math.max(peak, Math.hypot(re[b], im[b]));
      notes[k] = peak;
      total += peak;
    }
    if (total <= 0) continue;
    // Each frame counts by its loudness, compressed so loud sections don't drown the rest.
    const weight = Math.sqrt(energy / FRAME) / total;
    for (let k = 0; k < notes.length; k++) chroma[(LOW_NOTE + k) % 12] += notes[k] * weight;
  }
  const sum = chroma.reduce((a, b) => a + b, 0);
  if (sum > 0) for (let i = 0; i < 12; i++) chroma[i] /= sum;
  return chroma;
}

function correlation(a: ArrayLike<number>, b: ArrayLike<number>, shift: number): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + shift) % 12] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Best-matching key for a chromagram, or null when there's no tonal content. */
export function keyFromChroma(chroma: ArrayLike<number>): MusicalKey | null {
  let best: MusicalKey | null = null;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [['major', MAJOR], ['minor', MINOR]] as const) {
      const r = correlation(chroma, profile, tonic);
      if (!best || r > best.confidence) best = { tonic, mode, confidence: r };
    }
  }
  return best && best.confidence > 0.2 ? best : null;
}

export function detectKey(mono: Float32Array, sampleRate: number): MusicalKey | null {
  return keyFromChroma(chromagram(mono, sampleRate));
}

/** "A minor" style name, e.g. "Am" or "E♭". */
export function keyName(k: Pick<MusicalKey, 'tonic' | 'mode'>): string {
  const t = ((k.tonic % 12) + 12) % 12;
  return k.mode === 'major' ? NAMES[t] : `${MINOR_NAMES[t]}m`;
}

/** Camelot wheel code, e.g. 8A for A minor, 8B for C major. */
export function camelot(k: Pick<MusicalKey, 'tonic' | 'mode'>): string {
  const t = ((k.tonic % 12) + 12) % 12;
  const major = k.mode === 'major' ? t : (t + 3) % 12;
  return `${((major * 7 + 7) % 12) + 1}${k.mode === 'major' ? 'B' : 'A'}`;
}

/** The key after shifting by some semitones. */
export function shiftKey<K extends Pick<MusicalKey, 'tonic' | 'mode'>>(k: K, semitones: number): K {
  return { ...k, tonic: (((k.tonic + Math.round(semitones)) % 12) + 12) % 12 };
}
