import { describe, expect, it } from 'vitest';
import { decodeAiff, isAiff } from './aiff';

function writeExtended(v: DataView, at: number, n: number) {
  const e = Math.floor(Math.log2(n));
  v.setUint16(at, e + 16383);
  const mant = n / 2 ** e;
  const hi = Math.floor(mant * 2 ** 31);
  v.setUint32(at + 2, hi);
  v.setUint32(at + 6, 0);
}

function makeAiff(samples: number[][], sampleRate: number, bits: 16 | 24): ArrayBuffer {
  const channels = samples.length;
  const frames = samples[0].length;
  const bps = bits / 8;
  const ssnd = 8 + frames * channels * bps;
  const total = 12 + 8 + 18 + 8 + ssnd;
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  const put = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'FORM');
  v.setUint32(4, total - 8);
  put(8, 'AIFF');
  put(12, 'COMM');
  v.setUint32(16, 18);
  v.setInt16(20, channels);
  v.setUint32(22, frames);
  v.setInt16(26, bits);
  writeExtended(v, 28, sampleRate);
  put(38, 'SSND');
  v.setUint32(42, ssnd);
  v.setUint32(46, 0);
  v.setUint32(50, 0);
  let p = 54;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const x = Math.round(samples[c][f] * (2 ** (bits - 1) - 1));
      if (bits === 16) v.setInt16(p, x);
      else {
        const u = x < 0 ? x + 0x1000000 : x;
        v.setUint8(p, (u >> 16) & 0xff);
        v.setUint8(p + 1, (u >> 8) & 0xff);
        v.setUint8(p + 2, u & 0xff);
      }
      p += bps;
    }
  }
  return buf;
}

describe('AIFF', () => {
  it('decodes 16-bit stereo at 44.1 kHz', () => {
    const buf = makeAiff([[0, 0.5, -0.5], [1, -1, 0.25]], 44100, 16);
    expect(isAiff(buf)).toBe(true);
    const pcm = decodeAiff(buf);
    expect(pcm.sampleRate).toBe(44100);
    expect(pcm.channels).toHaveLength(2);
    expect(pcm.channels[0][1]).toBeCloseTo(0.5, 3);
    expect(pcm.channels[1][1]).toBeCloseTo(-1, 3);
  });
  it('decodes 24-bit mono at 48 kHz', () => {
    const pcm = decodeAiff(makeAiff([[0.25, -0.75]], 48000, 24));
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.channels[0][0]).toBeCloseTo(0.25, 5);
    expect(pcm.channels[0][1]).toBeCloseTo(-0.75, 5);
  });
  it('rejects other files', () => {
    expect(isAiff(new ArrayBuffer(4))).toBe(false);
  });
});
