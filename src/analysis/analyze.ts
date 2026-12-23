// Track analysis: 3-band waveform, BPM, a constant-tempo beat grid, phrases,
// and key. Pure functions over a mono signal, run inside the analysis worker.
import { filterInPlace } from './biquad';
import { detectKey, type MusicalKey } from './key';
import { detectPhrases, type Phrase } from './phrases';

export const ANALYSIS_VERSION = 2;

export interface Waveform {
  /** Bins per second of track time. */
  binsPerSec: number;
  /** Peak level per bin, 0-255, for each band. */
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface TrackAnalysis {
  version: number;
  durationSec: number;
  bpm: number;
  firstBeatSec: number;
  downbeat: number;
  /** Section starts on the beat grid; empty without a tempo. */
  phrases: Phrase[];
  key: MusicalKey | null;
  waveform: Waveform;
}

const WAVEFORM_BINS_PER_SEC = 150;
/** Onset envelope frame rate (frames per second). */
const ONSET_RATE = 200;
const MIN_BPM = 70;
const MAX_BPM = 180;
/** Low-band crossover and high-band crossover for the 3-band waveform, Hz. */
const LOW_HZ = 200;
const HIGH_HZ = 2500;

export function analyze(mono: Float32Array, sampleRate: number): TrackAnalysis {
  const durationSec = mono.length / sampleRate;
  const low = filterInPlace(filterInPlace(mono.slice(), 'lowpass', LOW_HZ, sampleRate), 'lowpass', LOW_HZ, sampleRate);
  const high = filterInPlace(mono.slice(), 'highpass', HIGH_HZ, sampleRate);
  const mid = filterInPlace(filterInPlace(mono.slice(), 'highpass', LOW_HZ, sampleRate), 'lowpass', HIGH_HZ, sampleRate);

  const waveform = buildWaveform(low, mid, high, sampleRate);
  const energies = [frameEnergy(low, sampleRate), frameEnergy(mid, sampleRate), frameEnergy(high, sampleRate)];
  const onset = onsetEnvelope(energies);
  const tempo = estimateTempo(onset);
  const downbeat = tempo.bpm > 0 ? findDownbeat(energies[0], tempo.bpm, tempo.firstBeatSec) : 0;
  return {
    version: ANALYSIS_VERSION,
    durationSec,
    bpm: tempo.bpm,
    firstBeatSec: tempo.firstBeatSec,
    downbeat,
    phrases: detectPhrases(energies, ONSET_RATE, tempo.bpm, tempo.firstBeatSec, downbeat),
    key: detectKey(mono, sampleRate),
    waveform,
  };
}

function buildWaveform(low: Float32Array, mid: Float32Array, high: Float32Array, sampleRate: number): Waveform {
  const bins = Math.ceil((low.length / sampleRate) * WAVEFORM_BINS_PER_SEC);
  const peaks = [new Float32Array(bins), new Float32Array(bins), new Float32Array(bins)];
  const bands = [low, mid, high];
  const step = sampleRate / WAVEFORM_BINS_PER_SEC;
  for (let b = 0; b < 3; b++) {
    const src = bands[b];
    const dst = peaks[b];
    for (let i = 0; i < bins; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(src.length, Math.floor((i + 1) * step));
      let p = 0;
      for (let j = start; j < end; j++) {
        const v = src[j] < 0 ? -src[j] : src[j];
        if (v > p) p = v;
      }
      dst[i] = p;
    }
  }
  // Normalize each band to its own loud level, then weight so the low band reads largest.
  const weights = [1, 0.8, 0.6];
  const out = peaks.map((p, b) => {
    const ref = percentile(p, 0.995) || 1;
    const u = new Uint8Array(bins);
    for (let i = 0; i < bins; i++) u[i] = Math.min(255, Math.round((p[i] / ref) * weights[b] * 255));
    return u;
  });
  return { binsPerSec: WAVEFORM_BINS_PER_SEC, low: out[0], mid: out[1], high: out[2] };
}

function percentile(data: Float32Array, q: number): number {
  if (data.length === 0) return 0;
  const sorted = Float32Array.from(data).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function frameEnergy(band: Float32Array, sampleRate: number): Float32Array {
  const hop = sampleRate / ONSET_RATE;
  const frames = Math.floor(band.length / hop);
  const e = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = Math.floor(f * hop);
    const end = Math.floor((f + 1) * hop);
    let s = 0;
    for (let j = start; j < end; j++) s += band[j] * band[j];
    e[f] = s / (end - start);
  }
  return e;
}

/** Spectral-flux style onset strength from low/mid/high frame energies, ONSET_RATE frames per second. */
export function onsetEnvelope(bands: Float32Array[]): Float32Array {
  const frames = bands[0].length;
  const weights = [1.0, 0.6, 0.4];
  const smooth = 4; // 20 ms trailing window, so a low sine's ripple doesn't read as new onsets
  const onset = new Float32Array(frames);
  for (let b = 0; b < 3; b++) {
    const e = bands[b];
    const ref = percentile(e, 0.99) || 1e-9;
    let prev = 0;
    let acc = 0;
    for (let f = 0; f < frames; f++) {
      acc += e[f];
      if (f >= smooth) acc -= e[f - smooth];
      const v = Math.log1p((1000 * (acc / smooth)) / ref);
      const d = v - prev;
      if (d > 0) onset[f] += d * weights[b];
      prev = v;
    }
  }
  // Keep only local peaks (within 50 ms) that stand above the slow-moving average.
  const win = Math.round(ONSET_RATE * 0.25);
  const reach = Math.round(ONSET_RATE * 0.05);
  const out = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += onset[f];
    if (f >= win) acc -= onset[f - win];
    const mean = acc / Math.min(f + 1, win);
    const v = onset[f] - mean;
    if (v <= 0) continue;
    let isPeak = true;
    for (let j = Math.max(0, f - reach); j <= Math.min(frames - 1, f + reach); j++) {
      if (onset[j] > onset[f] || (onset[j] === onset[f] && j < f)) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) out[f] = v;
  }
  return out;
}

interface Periodicity {
  magnitude: number;
  /** Phase offset of the pulse train, in onset frames (0..period). */
  offsetFrames: number;
}

/** Strength and phase of a pulse train with the given period, via one DFT bin. */
function periodicity(idx: Int32Array, val: Float32Array, periodFrames: number): Periodicity {
  const w = (2 * Math.PI) / periodFrames;
  let re = 0;
  let im = 0;
  for (let k = 0; k < idx.length; k++) {
    const a = w * idx[k];
    re += val[k] * Math.cos(a);
    im -= val[k] * Math.sin(a);
  }
  const magnitude = Math.hypot(re, im);
  let offset = (-Math.atan2(im, re) / w) % periodFrames;
  if (offset < 0) offset += periodFrames;
  return { magnitude, offsetFrames: offset };
}

function tempoPrior(bpm: number): number {
  const octaves = Math.log2(bpm / 125);
  return Math.exp(-0.5 * (octaves / 0.6) ** 2);
}

export function estimateTempo(onset: Float32Array): { bpm: number; firstBeatSec: number } {
  // Sparse form of the envelope: only frames with real onset strength.
  const threshold = 0;
  const idxList: number[] = [];
  const valList: number[] = [];
  for (let f = 0; f < onset.length; f++) {
    if (onset[f] > threshold) {
      idxList.push(f);
      valList.push(onset[f]);
    }
  }
  if (idxList.length < 8) return { bpm: 0, firstBeatSec: 0 };
  const idx = Int32Array.from(idxList);
  const val = Float32Array.from(valList);
  const period = (bpm: number) => (60 * ONSET_RATE) / bpm;

  // Coarse search, 0.1 BPM steps, scored with the double-time harmonic and a tempo prior.
  let best = 0;
  let bestScore = -1;
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.1) {
    const m = periodicity(idx, val, period(bpm)).magnitude;
    const m2 = periodicity(idx, val, period(bpm * 2)).magnitude;
    const score = (m + 0.5 * m2) * tempoPrior(bpm);
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }

  // Fine search around the winner.
  let fine = best;
  let fineMag = -1;
  // The double-time component counts too: off-beat hats sit half a period out of
  // phase at the beat rate (and would pull the estimate off) but in phase at 2x.
  for (let bpm = best - 0.15; bpm <= best + 0.15; bpm += 0.002) {
    const m = periodicity(idx, val, period(bpm)).magnitude + periodicity(idx, val, period(bpm * 2)).magnitude;
    if (m > fineMag) {
      fineMag = m;
      fine = bpm;
    }
  }
  const rounded = Math.round(fine);
  const bpm = Math.abs(fine - rounded) < 0.05 ? rounded : Math.round(fine * 100) / 100;

  const p = periodicity(idx, val, period(bpm));
  const beatSecs = 60 / bpm;
  // Each onset frame marks a rise that began within that frame, so the beat sits half a frame later.
  let firstBeatSec = (p.offsetFrames + 0.5) / ONSET_RATE;
  firstBeatSec %= beatSecs;
  return { bpm, firstBeatSec };
}

function findDownbeat(lowEnergy: Float32Array, bpm: number, firstBeatSec: number): number {
  const sums = [0, 0, 0, 0];
  const beatFrames = (60 / bpm) * ONSET_RATE;
  const first = firstBeatSec * ONSET_RATE;
  for (let k = 0; ; k++) {
    const f = Math.round(first + k * beatFrames);
    if (f >= lowEnergy.length) break;
    sums[k % 4] += lowEnergy[f];
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (sums[i] > sums[best] * 1.05) best = i;
  return best;
}
