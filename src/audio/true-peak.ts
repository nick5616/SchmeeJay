// True-peak measurement and a look-ahead true-peak limiter (ITU-R BS.1770
// style 4x oversampling). Pure code shared by the master worklets and tests.

const OVERSAMPLE = 4;
const TAPS_PER_PHASE = 12;
const TAPS = OVERSAMPLE * TAPS_PER_PHASE;

/** Polyphase coefficients of a windowed-sinc interpolation filter. */
function designPhases(): Float32Array[] {
  const h = new Float64Array(TAPS);
  const center = (TAPS - 1) / 2;
  for (let i = 0; i < TAPS; i++) {
    const t = (i - center) / OVERSAMPLE;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1));
    h[i] = sinc * w;
  }
  const phases: Float32Array[] = [];
  for (let p = 0; p < OVERSAMPLE; p++) {
    const c = new Float32Array(TAPS_PER_PHASE);
    let sum = 0;
    for (let k = 0; k < TAPS_PER_PHASE; k++) sum += c[k] = h[k * OVERSAMPLE + p];
    for (let k = 0; k < TAPS_PER_PHASE; k++) c[k] /= sum; // unity gain at DC for every phase
    phases.push(c);
  }
  return phases;
}

const PHASES = designPhases();
/** Input samples between a sample entering the detector and its peak being known. */
export const TRUE_PEAK_DELAY = TAPS_PER_PHASE / 2;

/** Streaming 4x true-peak detector for one channel. */
export class TruePeakDetector {
  private hist = new Float32Array(TAPS_PER_PHASE);
  private at = 0;

  /** Push one sample; returns the highest absolute interpolated value near it. */
  push(x: number): number {
    this.hist[this.at] = x;
    this.at = (this.at + 1) % TAPS_PER_PHASE;
    let peak = 0;
    for (const c of PHASES) {
      let acc = 0;
      // hist[at] is the oldest sample.
      for (let k = 0; k < TAPS_PER_PHASE; k++) acc += c[k] * this.hist[(this.at + k) % TAPS_PER_PHASE];
      const a = acc < 0 ? -acc : acc;
      if (a > peak) peak = a;
    }
    return peak;
  }
}

export function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}

/**
 * Brick-wall limiter on 4x true peaks. Gain drops ahead of each peak over the
 * look-ahead time (so no overshoot and no click) and recovers with `releaseSec`.
 */
export class TruePeakLimiter {
  readonly latency: number;
  private ceiling: number;
  private readonly look: number;
  private readonly releaseCoef: number;
  private readonly detectors: TruePeakDetector[];
  /** Required gain history, for the look-ahead minimum. */
  private req: Float32Array;
  private reqAt = 0;
  /** Held minimum history, for the smoothing average. */
  private held: Float32Array;
  private heldAt = 0;
  private heldSum: number;
  private gain = 1;
  /** Audio delay lines per channel. */
  private delay: Float32Array[];
  private delayAt = 0;
  /** Lowest gain applied since the last read, for a gain-reduction meter. */
  minGain = 1;

  constructor(sampleRate: number, channels: number, ceilingDb = -1, lookaheadSec = 0.0015, releaseSec = 0.1) {
    this.ceiling = dbToLinear(ceilingDb);
    this.look = Math.max(2, Math.round(lookaheadSec * sampleRate));
    this.releaseCoef = 1 - Math.exp(-1 / (releaseSec * sampleRate));
    this.detectors = Array.from({ length: channels }, () => new TruePeakDetector());
    this.req = new Float32Array(this.look).fill(1);
    this.held = new Float32Array(this.look).fill(1);
    this.heldSum = this.look;
    // The detector reports a sample TRUE_PEAK_DELAY late; the gain curve adds look - 1.
    this.latency = this.look - 1 + TRUE_PEAK_DELAY;
    this.delay = Array.from({ length: channels }, () => new Float32Array(this.latency + 1));
  }

  setCeilingDb(db: number) {
    this.ceiling = dbToLinear(db);
  }

  /** Process planar channels in place. */
  process(channels: Float32Array[]): void {
    const n = channels[0].length;
    const chs = Math.min(channels.length, this.detectors.length);
    const dlen = this.latency + 1;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < chs; c++) {
        const p = this.detectors[c].push(channels[c][i]);
        if (p > peak) peak = p;
      }
      const r = peak > this.ceiling ? this.ceiling / peak : 1;
      this.req[this.reqAt] = r;
      this.reqAt = (this.reqAt + 1) % this.look;
      let m = 1;
      for (let k = 0; k < this.look; k++) if (this.req[k] < m) m = this.req[k];
      this.heldSum += m - this.held[this.heldAt];
      this.held[this.heldAt] = m;
      this.heldAt = (this.heldAt + 1) % this.look;
      const target = this.heldSum / this.look;
      this.gain = target < this.gain ? target : this.gain + (target - this.gain) * this.releaseCoef;
      if (this.gain < this.minGain) this.minGain = this.gain;
      const readAt = (this.delayAt + 1) % dlen;
      for (let c = 0; c < chs; c++) {
        const line = this.delay[c];
        line[this.delayAt] = channels[c][i];
        channels[c][i] = line[readAt] * this.gain;
      }
      this.delayAt = readAt;
    }
  }
}
