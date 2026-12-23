import { describe, expect, it } from 'vitest';
import { TruePeakDetector, TruePeakLimiter } from './true-peak';

const SR = 48000;

/** Reference true peak: 32x band-limited (sinc) reconstruction. */
function referencePeak(x: Float32Array): number {
  let peak = 0;
  const half = 64;
  for (let i = half; i < x.length - half; i++) {
    for (let f = 0; f < 32; f++) {
      const t = i + f / 32;
      let v = 0;
      for (let k = i - half; k <= i + half; k++) {
        const d = t - k;
        v += x[k] * (d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos((Math.PI * d) / (half + 1)));
      }
      peak = Math.max(peak, Math.abs(v));
    }
  }
  return peak;
}

/** A sine at fs/4 whose samples miss its crests: sample peak 0.707, true peak 1. */
function intersample(n: number, amp: number) {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((Math.PI / 2) * i + Math.PI / 4);
  return x;
}

describe('true peak', () => {
  it('detector sees peaks between samples', () => {
    const d = new TruePeakDetector();
    let peak = 0;
    for (const v of intersample(400, 1)) peak = Math.max(peak, d.push(v));
    expect(peak).toBeGreaterThan(0.97);
    expect(peak).toBeLessThan(1.03);
  });

  it('limits true peaks to the ceiling', () => {
    // A loud mix: two tones plus a hard transient.
    const n = SR / 4;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      L[i] = 0.9 * Math.sin(2 * Math.PI * 11000 * t + 0.3) + 0.6 * Math.sin(2 * Math.PI * 60 * t);
      R[i] = 0.7 * Math.sin(2 * Math.PI * 12000 * t) + 0.6 * Math.sin(2 * Math.PI * 80 * t);
    }
    L.fill(1.5, 6000, 6010);
    const lim = new TruePeakLimiter(SR, 2, -1);
    for (let i = 0; i < n; i += 128) lim.process([L.subarray(i, i + 128), R.subarray(i, i + 128)]);
    const ceiling = 10 ** (-1 / 20);
    // Allow 0.25 dB for the 4x detector reading under the exact peak.
    expect(referencePeak(L.subarray(2000))).toBeLessThan(ceiling * 10 ** (0.25 / 20));
    expect(referencePeak(R.subarray(2000))).toBeLessThan(ceiling * 10 ** (0.25 / 20));
    }, 30_000); // the reference peak check oversamples heavily

  it('passes quiet audio unchanged, only delayed', () => {
    const n = 4096;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(i * 0.05);
    const y = x.slice();
    const lim = new TruePeakLimiter(SR, 1, -1);
    lim.process([y]);
    for (let i = lim.latency; i < n; i++) expect(y[i]).toBeCloseTo(x[i - lim.latency], 6);
  });
});
