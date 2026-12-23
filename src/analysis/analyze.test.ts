import { describe, expect, it } from 'vitest';
import { analyze } from './analyze';

/** A synthetic dance loop: kick on every beat, closed hat on the off-beats, a little noise. */
function synth(bpm: number, firstBeatSec: number, seconds: number, sampleRate = 44100): Float32Array {
  const out = new Float32Array(Math.floor(seconds * sampleRate));
  const beat = 60 / bpm;
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < out.length; i++) out[i] = rand() * 0.01;
  for (let t = firstBeatSec; t < seconds; t += beat) {
    const start = Math.round(t * sampleRate);
    for (let j = 0; j < sampleRate * 0.25 && start + j < out.length; j++) {
      const s = j / sampleRate;
      const f = 50 + 120 * Math.exp(-s * 40);
      out[start + j] += 0.9 * Math.sin(2 * Math.PI * f * s) * Math.exp(-s * 12);
    }
    const hat = Math.round((t + beat / 2) * sampleRate);
    for (let j = 0; j < sampleRate * 0.03 && hat + j < out.length; j++) {
      out[hat + j] += 0.25 * rand() * Math.exp(-(j / sampleRate) * 150);
    }
  }
  return out;
}

describe('analyze', () => {
  for (const [bpm, first] of [
    [128, 0.1],
    [100, 0.37],
    [140, 0.05],
    [122.5, 0.2],
  ] as const) {
    it(`finds ${bpm} BPM and the first beat`, () => {
      const a = analyze(synth(bpm, first, 40), 44100);
      expect(a.bpm).toBeCloseTo(bpm, 1);
      expect(Math.abs(a.firstBeatSec - first)).toBeLessThan(0.012);
    });
  }

  it('builds a 3-band waveform at 150 bins per second', () => {
    const a = analyze(synth(120, 0, 10), 44100);
    expect(a.waveform.binsPerSec).toBe(150);
    expect(a.waveform.low.length).toBe(1500);
    expect(Math.max(...a.waveform.low)).toBeGreaterThan(200);
    expect(a.durationSec).toBeCloseTo(10);
  });

  it('returns no tempo for silence', () => {
    const a = analyze(new Float32Array(44100 * 5), 44100);
    expect(a.bpm).toBe(0);
  });
});
