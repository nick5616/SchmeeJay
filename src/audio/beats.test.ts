import { describe, expect, it } from 'vitest';
import {
  beatInBar,
  crossfaderGains,
  eqDb,
  filterCutoffs,
  nextTempoRange,
  quantize,
  quantizeDown,
  syncTo,
  tempoMultiplier,
  trimGain,
  type BeatGrid,
} from './beats';

const grid: BeatGrid = { bpm: 120, firstBeatSec: 0.25, downbeat: 1 };

describe('beat grid', () => {
  it('quantizes to the nearest beat', () => {
    expect(quantize(0.74, grid)).toBeCloseTo(0.75);
    expect(quantize(0.99, grid)).toBeCloseTo(0.75);
    expect(quantize(1.01, grid)).toBeCloseTo(1.25);
  });
  it('quantizes down for loop starts', () => {
    expect(quantizeDown(1.24, grid)).toBeCloseTo(0.75);
    expect(quantizeDown(1.25, grid)).toBeCloseTo(1.25);
    expect(quantizeDown(3.0, grid, 4)).toBeCloseTo(2.25);
  });
  it('counts beats in the bar from the downbeat', () => {
    expect(beatInBar(0.25, grid)).toBe(4);
    expect(beatInBar(0.75, grid)).toBe(1);
    expect(beatInBar(2.25, grid)).toBe(4);
    expect(beatInBar(2.75, grid)).toBe(1);
  });
});

describe('tempo', () => {
  it('maps the slider through the range', () => {
    expect(tempoMultiplier(0, 0.1)).toBe(1);
    expect(tempoMultiplier(1, 0.06)).toBeCloseTo(1.06);
    expect(tempoMultiplier(-1, 0.16)).toBeCloseTo(0.84);
  });
  it('cycles ranges like SHIFT + BEAT SYNC', () => {
    expect(nextTempoRange(0.06)).toBe(0.1);
    expect(nextTempoRange(1)).toBe(0.06);
  });
  it('syncs tempo and phase', () => {
    const r = syncTo(128, 0.25, 125, 0.75);
    expect(r.multiplier).toBeCloseTo(1.024);
    expect(r.shiftSec).toBeCloseTo((-0.5 * 60) / 125);
  });
  it('syncs at double or half time when closer', () => {
    expect(syncTo(174, 0, 87, 0).multiplier).toBeCloseTo(1);
    expect(syncTo(85, 0, 170, 0).multiplier).toBeCloseTo(1);
  });
  it('takes the shortest way to the leader phase', () => {
    expect(syncTo(120, 0.9, 120, 0.1).shiftSec).toBeCloseTo((-0.2 * 60) / 120);
  });
});

describe('mixer curves', () => {
  it('has unity at center', () => {
    expect(trimGain(0.5)).toBeCloseTo(1);
    expect(eqDb(0.5)).toBe(0);
    expect(filterCutoffs(0.5)).toEqual({ lowpassHz: 22000, highpassHz: 10 });
  });
  it('kills at the bottom of TRIM and EQ range', () => {
    expect(trimGain(0)).toBe(0);
    expect(eqDb(0)).toBe(-26);
    expect(eqDb(1)).toBe(6);
  });
  it('sweeps the filter both ways', () => {
    expect(filterCutoffs(0).lowpassHz).toBeCloseTo(120);
    expect(filterCutoffs(1).highpassHz).toBeCloseTo(9000);
  });
  it('keeps constant power across the crossfader', () => {
    for (const x of [0, 0.25, 0.5, 0.75, 1]) {
      const [a, b] = crossfaderGains(x);
      expect(a * a + b * b).toBeCloseTo(1);
    }
  });
});
