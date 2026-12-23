import { describe, expect, it } from 'vitest';
import { InputTracker } from './inputs';

function spectrum(low: number, mid: number, high: number) {
  const s = new Uint8Array(1024);
  const binHz = 48000 / 2 / 1024;
  for (let i = 0; i < s.length; i++) {
    const f = i * binHz;
    s[i] = Math.round(255 * (f < 200 ? low : f < 2500 ? mid : high));
  }
  return s;
}

describe('InputTracker', () => {
  it('normalizes bands to their recent peak', () => {
    const t = new InputTracker();
    let out = t.update(0, spectrum(0.2, 0.1, 0.05), 48000, null);
    for (let i = 1; i < 30; i++) out = t.update(i * 16, spectrum(0.2, 0.1, 0.05), 48000, null);
    expect(out.bass).toBeGreaterThan(0.9);
    // Quieter bass reads lower; silence reads zero after the release.
    for (let i = 30; i < 40; i++) out = t.update(i * 16, spectrum(0.1, 0.1, 0.05), 48000, null);
    expect(out.bass).toBeLessThan(0.7);
    for (let i = 40; i < 90; i++) out = t.update(i * 16, spectrum(0, 0, 0), 48000, null);
    expect(out.bass).toBeLessThan(0.01);
  });

  it('finds onsets in a steady pulse', () => {
    const t = new InputTracker();
    let onsets = 0;
    let last = 0;
    for (let i = 0; i < 240; i++) {
      const hit = i % 30 < 3;
      const out = t.update(i * 16.7, hit ? spectrum(0.8, 0.5, 0.3) : spectrum(0.05, 0.05, 0.02), 48000, null);
      if (out.onset > 0.99 && last <= 0.99) onsets++;
      last = out.onset;
    }
    expect(onsets).toBeGreaterThanOrEqual(7);
    expect(onsets).toBeLessThanOrEqual(8);
  });

  it('reports beat pulses and phrase changes from the beat position', () => {
    const t = new InputTracker();
    const at = (phraseBeat: number, beatPhase = 0) => t.update(phraseBeat * 500, null, 48000, { bpm: 120, beatPhase, barPhase: 0, phraseBeat });
    expect(at(0).beat).toBe(1);
    expect(at(10).phraseChange).toBe(false);
    expect(at(0.2).phraseChange).toBe(true);
    expect(at(31).phraseChange).toBe(false);
    expect(at(32.1).phraseChange).toBe(true);
    const off = t.update(20000, null, 48000, null);
    expect(off.hasBeat).toBe(false);
  });
});
