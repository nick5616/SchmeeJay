import { describe, expect, it } from 'vitest';
import { FlashLimiter, maxFlashesPerSecond, relativeLuminance } from './flash';

function run(fn: (t: number) => number, seconds: number, fps = 60, limit = true) {
  const lim = new FlashLimiter();
  const out: { t: number; l: number }[] = [];
  for (let i = 0; i < seconds * fps; i++) {
    const t = (i * 1000) / fps;
    const want = fn(t);
    out.push({ t, l: limit ? lim.next(t, want) : want });
  }
  return out;
}

const square = (hz: number, lo: number, hi: number) => (t: number) => (Math.floor((t / 1000) * hz * 2) % 2 ? lo : hi);

describe('FlashLimiter', () => {
  it('holds an 8 Hz strobe to three flashes a second', () => {
    expect(maxFlashesPerSecond(run(square(8, 0.05, 0.9), 4, 60, false))).toBeGreaterThan(6);
    expect(maxFlashesPerSecond(run(square(8, 0.05, 0.9), 4))).toBeLessThanOrEqual(3);
  });

  it('holds strobes at any frame rate and duty cycle', () => {
    for (const fps of [24, 30, 60, 120]) {
      for (const hz of [3.5, 5, 12, 25]) {
        expect(maxFlashesPerSecond(run(square(hz, 0, 1), 3, fps))).toBeLessThanOrEqual(3);
      }
    }
    // Short bright blips, like a beat flash at 16ths.
    const blip = (t: number) => ((t % 117) < 25 ? 0.8 : 0.1);
    expect(maxFlashesPerSecond(run(blip, 3))).toBeLessThanOrEqual(3);
  });

  it('leaves slow flashes and small flicker alone', () => {
    const slow = square(1.5, 0.1, 0.9);
    const lim = run(slow, 3);
    const raw = run(slow, 3, 60, false);
    expect(lim.map((p) => p.l)).toEqual(raw.map((p) => p.l));
    const flicker = (t: number) => 0.4 + 0.04 * Math.sin(t / 10);
    expect(run(flicker, 2).every((p, i) => p.l === flicker(p.t) || i === 0)).toBe(true);
  });

  it('keeps a held-back change under the threshold', () => {
    const lim = new FlashLimiter();
    let t = 0;
    const seq = [0.1, 0.9, 0.1, 0.9, 0.1, 0.9, 0.1];
    for (const v of seq) lim.next((t += 50), v);
    // Six changes used in this second: the next rise is held near the dark level.
    const held = lim.next((t += 50), 0.9);
    expect(held).toBeLessThan(0.2);
    // Well under the threshold, so measuring error on screen can't make it count.
    expect(held - 0.1).toBeLessThanOrEqual(0.05 + 1e-9);
    // A second after the first change, the quota is back.
    expect(lim.next(t + 1000, 0.9)).toBeCloseTo(0.9);
  });

  it('measures luminance like WCAG', () => {
    expect(relativeLuminance(1, 1, 1)).toBeCloseTo(1);
    expect(relativeLuminance(0, 0, 0)).toBe(0);
    expect(relativeLuminance(0.5, 0.5, 0.5)).toBeCloseTo(0.214, 2);
  });
});
