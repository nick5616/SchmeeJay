// Turns what this device hears into visual inputs: band energies, loudness and
// onsets from a local analyser (always in sync, since it's the same audio),
// plus beat, bar, and phrase position from the DJ's beat feed (applied at the
// moment the matching audio plays).
import { beatPulse, type InputValues } from './scene';

/** Band energies 0..1 from an analyser's byte spectrum (low < 200 Hz < mid < 2.5 kHz < high). */
export function bandEnergy(spectrum: Uint8Array, sampleRate: number): [number, number, number] {
  const binHz = sampleRate / 2 / spectrum.length;
  const sums = [0, 0, 0];
  const counts = [0, 0, 0];
  for (let i = 1; i < spectrum.length; i++) {
    const f = i * binHz;
    const b = f < 200 ? 0 : f < 2500 ? 1 : 2;
    sums[b] += spectrum[i];
    counts[b]++;
  }
  return sums.map((v, i) => (counts[i] ? v / counts[i] / 255 : 0)) as [number, number, number];
}

/** Where the beat is, as heard: from a beat frame or the DJ's own decks. */
export interface BeatPosition {
  bpm: number;
  beatPhase: number;
  barPhase: number;
  phraseBeat: number;
}

export interface TrackerOutput extends InputValues {
  /** A phrase started this frame (from the analysis, or every 8 bars without one). */
  phraseChange: boolean;
}

/** Spots phrase starts in a stream of beat positions: from the analysis, or every 8 bars without one. */
export class PhraseWatcher {
  private last = NaN;

  update(beat: BeatPosition | null): boolean {
    if (!beat || beat.bpm <= 0) {
      this.last = NaN;
      return false;
    }
    const pb = beat.phraseBeat;
    const prev = this.last;
    this.last = pb;
    if (Number.isNaN(prev)) return false;
    return pb < prev - 1 || Math.floor(pb / 32) > Math.floor(prev / 32);
  }
}

const PEAK_DECAY_S = 5;
const RELEASE_S = 0.12;
const ONSET_DECAY_S = 0.12;

export class InputTracker {
  private peaks = [0.08, 0.08, 0.08, 0.08];
  private smooth = [0, 0, 0, 0];
  private prev: Uint8Array | null = null;
  private fluxAvg = 0;
  private onset = 0;
  private lastOnsetMs = -1e9;
  private phrases = new PhraseWatcher();
  private lastMs = NaN;

  update(nowMs: number, spectrum: Uint8Array | null, sampleRate: number, beat: BeatPosition | null): TrackerOutput {
    const dt = Number.isNaN(this.lastMs) ? 1 / 60 : Math.min(0.25, Math.max(0, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;
    this.onset *= Math.exp(-dt / ONSET_DECAY_S);
    const raw = [0, 0, 0, 0];
    if (spectrum) {
      const [lo, mid, hi] = bandEnergy(spectrum, sampleRate);
      raw[0] = lo;
      raw[1] = mid;
      raw[2] = hi;
      raw[3] = (lo + mid + hi) / 3;
      this.detectOnset(nowMs, spectrum, dt);
    }
    // Normalize each band to its recent peak, so quiet and loud mixes both move the visuals.
    const peakKeep = Math.exp(-dt / PEAK_DECAY_S);
    const release = Math.exp(-dt / RELEASE_S);
    const norm = raw.map((v, i) => {
      this.peaks[i] = Math.max(v, this.peaks[i] * peakKeep, 0.08);
      const n = Math.min(1, v / this.peaks[i]);
      // Gate near-silence so hiss doesn't wiggle the scene.
      const gated = v < 0.02 ? 0 : n;
      this.smooth[i] = gated > this.smooth[i] ? gated : this.smooth[i] * release + gated * (1 - release);
      return this.smooth[i];
    });

    const hasBeat = !!beat && beat.bpm > 0;
    const phraseChange = this.phrases.update(beat);
    const beatPhase = hasBeat ? beat!.beatPhase : 0;
    return {
      bass: norm[0],
      mid: norm[1],
      high: norm[2],
      level: norm[3],
      onset: this.onset,
      beat: hasBeat ? beatPulse(beatPhase) : this.onset,
      bar: hasBeat ? (beat!.barPhase < 0.25 ? beatPulse(beatPhase) : 0) : 0,
      beatPhase,
      hasBeat,
      phraseChange,
    };
  }

  /** Spectral flux above a running average marks an onset (kick, snare, hat). */
  private detectOnset(nowMs: number, spectrum: Uint8Array, dt: number) {
    if (!this.prev || this.prev.length !== spectrum.length) {
      this.prev = new Uint8Array(spectrum);
      return;
    }
    let flux = 0;
    const n = Math.min(spectrum.length, 512);
    for (let i = 1; i < n; i++) {
      const d = spectrum[i] - this.prev[i];
      if (d > 0) flux += d;
    }
    this.prev.set(spectrum);
    flux /= n * 255;
    const k = Math.exp(-dt / 0.5);
    const avg = this.fluxAvg;
    this.fluxAvg = avg * k + flux * (1 - k);
    if (flux > avg * 1.8 + 0.004 && nowMs - this.lastOnsetMs > 90) {
      this.lastOnsetMs = nowMs;
      this.onset = 1;
    }
  }
}
