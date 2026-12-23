import { describe, expect, it } from 'vitest';
import { camelot, detectKey, keyName, shiftKey } from './key';

const SR = 22050;

/** Chords as MIDI note lists, one per bar, played with a few harmonics. */
function progression(chords: number[][], barSec = 2, repeats = 4): Float32Array {
  const out = new Float32Array(Math.floor(chords.length * barSec * repeats * SR));
  let t0 = 0;
  for (let r = 0; r < repeats; r++) {
    for (const chord of chords) {
      const start = Math.round(t0 * SR);
      const len = Math.round(barSec * SR);
      for (const note of chord) {
        const f = 440 * 2 ** ((note - 69) / 12);
        for (let j = 0; j < len && start + j < out.length; j++) {
          const t = j / SR;
          const env = Math.min(1, t * 50) * Math.exp(-t * 0.8);
          let v = 0;
          for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * t) / (h * h);
          out[start + j] += 0.08 * env * v;
        }
      }
      t0 += barSec;
    }
  }
  return out;
}

describe('key detection', () => {
  it('finds C major from I-IV-V-I', () => {
    const k = detectKey(progression([[48, 60, 64, 67], [53, 60, 65, 69], [55, 59, 62, 67], [48, 60, 64, 67]]), SR);
    expect(k && keyName(k)).toBe('C');
  });

  it('finds A minor from i-iv-V-i', () => {
    const k = detectKey(progression([[45, 57, 60, 64], [50, 57, 62, 65], [52, 56, 59, 64], [45, 57, 60, 64]]), SR);
    expect(k && keyName(k)).toBe('Am');
  });

  it('finds F♯ minor when the A minor progression is moved down 3 semitones', () => {
    const down = (c: number[]) => c.map((n) => n - 3);
    const k = detectKey(progression([[45, 57, 60, 64], [50, 57, 62, 65], [52, 56, 59, 64], [45, 57, 60, 64]].map(down)), SR);
    expect(k && keyName(k)).toBe('F♯m');
  });

  it('returns null for silence', () => {
    expect(detectKey(new Float32Array(SR * 4), SR)).toBeNull();
  });

  it('gives Camelot codes', () => {
    expect(camelot({ tonic: 0, mode: 'major' })).toBe('8B');
    expect(camelot({ tonic: 9, mode: 'minor' })).toBe('8A');
    expect(camelot({ tonic: 7, mode: 'major' })).toBe('9B');
    expect(camelot({ tonic: 5, mode: 'major' })).toBe('7B');
    expect(camelot({ tonic: 2, mode: 'minor' })).toBe('7A');
    expect(camelot({ tonic: 6, mode: 'major' })).toBe('2B');
    expect(keyName(shiftKey({ tonic: 9, mode: 'minor' }, 2))).toBe('Bm');
    expect(keyName(shiftKey({ tonic: 0, mode: 'major' }, -1))).toBe('B');
  });
});
