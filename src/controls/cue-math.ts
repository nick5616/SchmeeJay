// Pure helpers for memory cues and beat tapping (unit-tested in cue-math.test.ts).
import type { MemoryCue } from '../library/types';

/** Two memory cues closer than this are the same cue. */
const SAME_CUE_SEC = 0.01;

export function sortCues(list: readonly MemoryCue[]): MemoryCue[] {
  return [...list].sort((a, b) => a.sec - b.sec);
}

/** Add a memory cue, keeping the list sorted. A loop replaces a plain cue at the same spot. */
export function addMemoryCue(
  list: readonly MemoryCue[],
  cue: MemoryCue,
  limit: number,
): { list: MemoryCue[]; result: 'added' | 'duplicate' | 'full' } {
  const same = list.findIndex((c) => Math.abs(c.sec - cue.sec) < SAME_CUE_SEC);
  if (same >= 0) {
    const old = list[same];
    if (old.endSec === cue.endSec || (cue.endSec !== undefined && old.endSec !== undefined && Math.abs(old.endSec - cue.endSec) < SAME_CUE_SEC)) {
      return { list: sortCues(list), result: 'duplicate' };
    }
    const next = [...list];
    next[same] = cue;
    return { list: sortCues(next), result: 'added' };
  }
  if (list.length >= limit) return { list: sortCues(list), result: 'full' };
  return { list: sortCues([...list, cue]), result: 'added' };
}

/**
 * The memory cue CUE/LOOP CALL goes to from `here`. Going back skips a cue the
 * playhead has only just passed, so repeated presses keep moving back.
 */
export function adjacentMemoryCue(list: readonly MemoryCue[], here: number, dir: -1 | 1): MemoryCue | null {
  const sorted = sortCues(list);
  if (dir > 0) return sorted.find((c) => c.sec > here + 0.05) ?? null;
  for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i].sec < here - 0.25) return sorted[i];
  return null;
}

/** The memory cue at the playhead (within `tolerance`), for DELETE. */
export function memoryCueAt(list: readonly MemoryCue[], here: number, tolerance: number): MemoryCue | null {
  let best: MemoryCue | null = null;
  for (const c of list) {
    const d = Math.abs(c.sec - here);
    if (d <= tolerance && (!best || d < Math.abs(best.sec - here))) best = c;
  }
  return best;
}

export const TAP_MIN = 4;
const TAP_MIN_BPM = 60;
const TAP_MAX_BPM = 200;

/**
 * Beat grid from taps: `heardSec` is the track position the DJ heard at each tap.
 * A least-squares line through (tap number, position) gives the beat length
 * (slope) and a beat position (intercept). Null when there are too few taps or
 * the tempo is out of range.
 */
export function gridFromTaps(heardSec: readonly number[]): { bpm: number; firstBeatSec: number } | null {
  const n = heardSec.length;
  if (n < TAP_MIN) return null;
  const meanI = (n - 1) / 2;
  const meanP = heardSec.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - meanI) * (heardSec[i] - meanP);
    den += (i - meanI) ** 2;
  }
  const beat = num / den;
  if (!(beat > 0)) return null;
  const bpm = 60 / beat;
  if (bpm < TAP_MIN_BPM || bpm > TAP_MAX_BPM) return null;
  const anchor = meanP - meanI * beat;
  const firstBeatSec = ((anchor % beat) + beat) % beat;
  return { bpm: Math.round(bpm * 100) / 100, firstBeatSec };
}
