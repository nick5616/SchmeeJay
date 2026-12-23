// Flash limiter. WCAG 2.3.1: no more than three flashes in any one second,
// where a flash is a pair of opposing changes in relative luminance of 10% or
// more. The renderer measures the luminance it is about to show and asks this
// limiter what it may show instead. Any luminance swing counts, whatever caused
// it: a beat route, a MilkDrop preset, a scene change, or blackout.

/** A change of this size (relative luminance, 0..1) is one half of a flash. */
export const FLASH_THRESHOLD = 0.1;
export const MAX_FLASHES_PER_SECOND = 3;
const MAX_TRANSITIONS = MAX_FLASHES_PER_SECOND * 2;
/**
 * The screen can differ from what the limiter decided by a few hundredths (the
 * luminance pass samples the frame, 8-bit rounding, the hold blend), so the
 * limiter works with slack: it counts swings from 85% of the threshold and
 * holds back swings to half of it.
 */
const COUNT_AT = FLASH_THRESHOLD * 0.85;
const HOLD_TO = FLASH_THRESHOLD * 0.5;

export class FlashLimiter {
  private transitions: number[] = [];
  /** Direction of the last counted change: 1 brighter, -1 darker, 0 none yet. */
  private dir = 0;
  /** The extreme reached since the last counted change (or the starting level). */
  private ref = NaN;
  private lo = NaN;
  private hi = NaN;

  /** Luminance the screen may show now, given the luminance it would show. */
  next(nowMs: number, wanted: number): number {
    while (this.transitions.length && nowMs - this.transitions[0] >= 1000) this.transitions.shift();
    const full = this.transitions.length >= MAX_TRANSITIONS;
    if (Number.isNaN(this.ref)) {
      this.ref = this.lo = this.hi = wanted;
      return wanted;
    }
    let out = wanted;
    if (this.dir === 0) {
      // No change counted yet: track the range seen and count the first big swing.
      if (wanted - this.lo >= COUNT_AT) out = this.count(nowMs, full, 1, this.lo, wanted);
      else if (this.hi - wanted >= COUNT_AT) out = this.count(nowMs, full, -1, this.hi, wanted);
      if (this.dir === 0) {
        this.lo = Math.min(this.lo, out);
        this.hi = Math.max(this.hi, out);
      }
      return out;
    }
    if (this.dir > 0) {
      if (wanted >= this.ref) this.ref = wanted;
      else if (this.ref - wanted >= COUNT_AT) out = this.count(nowMs, full, -1, this.ref, wanted);
    } else {
      if (wanted <= this.ref) this.ref = wanted;
      else if (wanted - this.ref >= COUNT_AT) out = this.count(nowMs, full, 1, this.ref, wanted);
    }
    return out;
  }

  /** A swing from `from` to `to` in direction `dir`: count it, or hold it under the threshold. */
  private count(nowMs: number, full: boolean, dir: number, from: number, to: number): number {
    if (full) return from + dir * HOLD_TO;
    this.transitions.push(nowMs);
    this.dir = dir;
    this.ref = to;
    return to;
  }

  reset(): void {
    this.transitions = [];
    this.dir = 0;
    this.ref = this.lo = this.hi = NaN;
  }
}

/**
 * Counts flashes in a luminance series, for checking output: the most flashes
 * (pairs of opposing 10% changes) that land in any one-second window.
 */
export function maxFlashesPerSecond(series: { t: number; l: number }[]): number {
  const changes: number[] = [];
  let dir = 0;
  let ref = NaN;
  let lo = NaN;
  let hi = NaN;
  for (const { t, l } of series) {
    if (Number.isNaN(ref)) {
      ref = lo = hi = l;
      continue;
    }
    if (dir === 0) {
      if (l - lo >= FLASH_THRESHOLD) (dir = 1), (ref = l), changes.push(t);
      else if (hi - l >= FLASH_THRESHOLD) (dir = -1), (ref = l), changes.push(t);
      lo = Math.min(lo, l);
      hi = Math.max(hi, l);
    } else if (dir > 0) {
      if (l >= ref) ref = l;
      else if (ref - l >= FLASH_THRESHOLD) (dir = -1), (ref = l), changes.push(t);
    } else {
      if (l <= ref) ref = l;
      else if (l - ref >= FLASH_THRESHOLD) (dir = 1), (ref = l), changes.push(t);
    }
  }
  let most = 0;
  for (let i = 0, j = 0; i < changes.length; i++) {
    while (changes[i] - changes[j] >= 1000) j++;
    most = Math.max(most, i - j + 1);
  }
  return Math.floor(most / 2);
}

/** Relative luminance (WCAG) of an sRGB color given as 0..1 components. */
export function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
