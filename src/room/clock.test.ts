import { describe, expect, it } from 'vitest';
import { estimateOffset, type ClockSample } from './clock';

describe('room clock', () => {
  it('recovers the offset from symmetric round trips', () => {
    const offset = 1234.5;
    const samples: ClockSample[] = [10, 20, 30].map((t0) => ({ t0, ts: t0 + 4 + offset, t1: t0 + 8 }));
    const est = estimateOffset(samples)!;
    expect(est.offset).toBeCloseTo(offset, 6);
    expect(est.rtt).toBe(8);
  });

  it('ignores slow, lopsided round trips', () => {
    const offset = -500;
    const good: ClockSample[] = Array.from({ length: 4 }, (_, i) => ({ t0: i * 100, ts: i * 100 + 5 + offset, t1: i * 100 + 10 }));
    // Queued on the way back: reply arrived 200 ms late, which would skew the offset by 100 ms.
    const bad: ClockSample[] = Array.from({ length: 10 }, (_, i) => ({ t0: 1000 + i * 100, ts: 1000 + i * 100 + 5 + offset, t1: 1000 + i * 100 + 210 }));
    const est = estimateOffset([...good, ...bad])!;
    expect(Math.abs(est.offset - offset)).toBeLessThan(0.01);
  });

  it('needs samples', () => {
    expect(estimateOffset([])).toBeNull();
  });
});
