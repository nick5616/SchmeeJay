import { describe, expect, it } from 'vitest';
import { analyze } from './analyze';
import { phraseBeat } from './phrases';

const SR = 22050;

/**
 * 120 BPM arrangement: 16 bars of hats only, 16 bars full (kick, bass, hats),
 * 8 bars breakdown (hats and a pad), 16 bars full again.
 */
function arrangement(firstBeatSec: number): Float32Array {
  const bpm = 120;
  const beat = 60 / bpm;
  const sections: ['intro' | 'full' | 'break', number][] = [['intro', 16], ['full', 16], ['break', 8], ['full', 16]];
  const totalBars = sections.reduce((a, [, b]) => a + b, 0);
  const out = new Float32Array(Math.ceil((firstBeatSec + totalBars * 4 * beat + 1) * SR));
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let bar = 0;
  for (const [kind, bars] of sections) {
    for (let b = 0; b < bars; b++, bar++) {
      for (let k = 0; k < 4; k++) {
        const t = firstBeatSec + (bar * 4 + k) * beat;
        const i0 = Math.round(t * SR);
        // Hats on every off-beat, always.
        const hat = Math.round((t + beat / 2) * SR);
        for (let j = 0; j < SR * 0.03; j++) out[hat + j] += 0.2 * rand() * Math.exp(-(j / SR) * 150);
        if (kind === 'full') {
          for (let j = 0; j < SR * 0.3; j++) {
            const s = j / SR;
            out[i0 + j] += 0.9 * Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-s * 40)) * s) * Math.exp(-s * 10);
          }
          for (let j = 0; j < beat * SR; j++) out[i0 + j] += 0.25 * Math.sin((2 * Math.PI * 55 * j) / SR);
        }
        if (kind === 'break') {
          for (let j = 0; j < beat * SR; j++) out[i0 + j] += 0.15 * Math.sin((2 * Math.PI * 440 * j) / SR) * (k === 0 ? 1 : 0.8);
        }
      }
    }
  }
  return out;
}

describe('phrases', () => {
  it('finds section changes on the bar lines', () => {
    const a = analyze(arrangement(0.25), SR);
    expect(a.bpm).toBeCloseTo(120, 1);
    const bars = a.phrases.map((p) => (p.beat - a.phrases[0].beat) / 4);
    expect(bars).toEqual([0, 16, 32, 40]);
    // The full sections are louder than the intro.
    expect(a.phrases[1].energy).toBeGreaterThan(a.phrases[0].energy);
    expect(a.phrases[3].energy).toBeGreaterThan(a.phrases[2].energy);
  });

  it('counts beats into the current phrase', () => {
    const p = [{ beat: 0, energy: 0 }, { beat: 64, energy: 1 }];
    expect(phraseBeat(p, 10)).toBe(10);
    expect(phraseBeat(p, 70)).toBe(6);
  });
});
