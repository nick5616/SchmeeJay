import { describe, expect, it } from 'vitest';
import { addMemoryCue, adjacentMemoryCue, gridFromTaps, memoryCueAt } from './cue-math';

describe('memory cues', () => {
  it('adds sorted, refuses duplicates and a full list, and lets a loop replace a cue', () => {
    let r = addMemoryCue([], { sec: 20 }, 3);
    r = addMemoryCue(r.list, { sec: 5 }, 3);
    expect(r.result).toBe('added');
    expect(r.list.map((c) => c.sec)).toEqual([5, 20]);
    expect(addMemoryCue(r.list, { sec: 5.004 }, 3).result).toBe('duplicate');
    const loop = addMemoryCue(r.list, { sec: 5, endSec: 7 }, 3);
    expect(loop.result).toBe('added');
    expect(loop.list[0]).toEqual({ sec: 5, endSec: 7 });
    r = addMemoryCue(r.list, { sec: 30 }, 3);
    expect(addMemoryCue(r.list, { sec: 40 }, 3).result).toBe('full');
  });

  it('calls the next and previous cue', () => {
    const list = [{ sec: 10 }, { sec: 2 }, { sec: 30 }];
    expect(adjacentMemoryCue(list, 10, 1)?.sec).toBe(30);
    expect(adjacentMemoryCue(list, 10.1, -1)?.sec).toBe(2);
    expect(adjacentMemoryCue(list, 11, -1)?.sec).toBe(10);
    expect(adjacentMemoryCue(list, 31, 1)).toBeNull();
    expect(adjacentMemoryCue(list, 1, -1)).toBeNull();
  });

  it('finds the cue at the playhead', () => {
    const list = [{ sec: 10 }, { sec: 10.4 }];
    expect(memoryCueAt(list, 10.3, 0.5)?.sec).toBe(10.4);
    expect(memoryCueAt(list, 12, 0.5)).toBeNull();
  });
});

describe('gridFromTaps', () => {
  it('finds BPM and beat phase from slightly late or early taps', () => {
    const beat = 60 / 128;
    const first = 0.12;
    const jitter = [0.01, -0.012, 0.004, -0.006, 0.009, -0.003, 0.0, 0.007];
    const taps = jitter.map((j, i) => first + (20 + i) * beat + j);
    const g = gridFromTaps(taps)!;
    expect(Math.abs(g.bpm - 128)).toBeLessThan(0.5);
    const phase = Math.abs(g.firstBeatSec - first);
    expect(Math.min(phase, (60 / g.bpm) - phase)).toBeLessThan(0.01);
  });

  it('needs four taps and a sane tempo', () => {
    expect(gridFromTaps([1, 1.5, 2])).toBeNull();
    expect(gridFromTaps([1, 1.1, 1.2, 1.3])).toBeNull(); // 600 BPM
    expect(gridFromTaps([1, 1, 1, 1])).toBeNull();
  });
});
