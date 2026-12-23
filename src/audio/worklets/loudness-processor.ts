// Master loudness meter: K-weighted momentary (400 ms) and short-term (3 s) LUFS
// per ITU-R BS.1770, plus 4x-oversampled true peak. Posts readings ten times a second.
import { TruePeakDetector } from '../true-peak';

interface Biquad {
  b0: number; b1: number; b2: number; a1: number; a2: number;
}

function highShelf(fs: number): Biquad {
  const G = 4.0, Q = 1 / Math.SQRT2, fc = 1500;
  const A = Math.pow(10, G / 40);
  const w0 = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w0) / (2 * Q);
  const cos = Math.cos(w0);
  const sq = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * cos + sq;
  return {
    b0: (A * (A + 1 + (A - 1) * cos + sq)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * cos)) / a0,
    b2: (A * (A + 1 + (A - 1) * cos - sq)) / a0,
    a1: (2 * (A - 1 - (A + 1) * cos)) / a0,
    a2: (A + 1 - (A - 1) * cos - sq) / a0,
  };
}

function highPass(fs: number): Biquad {
  const Q = 0.5, fc = 38;
  const w0 = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w0) / (2 * Q);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

class Filter {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  constructor(private c: Biquad) {}
  step(x: number): number {
    const c = this.c;
    const y = c.b0 * x + c.b1 * this.x1 + c.b2 * this.x2 - c.a1 * this.y1 - c.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

const BLOCK_SEC = 0.1;

class LoudnessProcessor extends AudioWorkletProcessor {
  private chains = [0, 1].map(() => [new Filter(highShelf(sampleRate)), new Filter(highPass(sampleRate))]);
  private blockSize = Math.round(BLOCK_SEC * sampleRate);
  private acc = 0;
  private count = 0;
  private peak = 0;
  private tp = [new TruePeakDetector(), new TruePeakDetector()];
  /** Mean-square energy of the last 30 blocks of 100 ms. */
  private blocks: number[] = [];

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const L = input[0];
    const R = input[1] ?? input[0];
    for (let i = 0; i < L.length; i++) {
      const l = this.chains[0][1].step(this.chains[0][0].step(L[i]));
      const r = this.chains[1][1].step(this.chains[1][0].step(R[i]));
      this.acc += l * l + r * r;
      const p = Math.max(this.tp[0].push(L[i]), this.tp[1].push(R[i]));
      if (p > this.peak) this.peak = p;
      if (++this.count >= this.blockSize) {
        this.blocks.push(this.acc / this.count);
        if (this.blocks.length > 30) this.blocks.shift();
        this.acc = 0;
        this.count = 0;
        this.report();
      }
    }
    return true;
  }

  private report() {
    const lufs = (n: number) => {
      const slice = this.blocks.slice(-n);
      const ms = slice.reduce((a, b) => a + b, 0) / slice.length;
      return ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity;
    };
    this.port.postMessage({
      momentary: lufs(4),
      shortTerm: lufs(30),
      peakDb: this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity,
    });
    this.peak = 0;
  }
}

registerProcessor('shmeejay-loudness', LoudnessProcessor);
