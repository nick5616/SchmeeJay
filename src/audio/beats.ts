// Pure beat-grid and mixer math. No audio objects, so all of it is unit-tested.

export interface BeatGrid {
  bpm: number;
  /** Time of the first beat at or after 0, in seconds. */
  firstBeatSec: number;
  /** Which beat (0-3, counted from firstBeat) is the first downbeat of a bar. */
  downbeat: number;
}

export const TEMPO_RANGES = [0.06, 0.1, 0.16, 1] as const;
export type TempoRange = (typeof TEMPO_RANGES)[number];

export function tempoRangeLabel(r: TempoRange): string {
  return r === 1 ? 'WIDE' : `±${Math.round(r * 100)}%`;
}

export function nextTempoRange(r: TempoRange): TempoRange {
  const i = TEMPO_RANGES.indexOf(r);
  return TEMPO_RANGES[(i + 1) % TEMPO_RANGES.length];
}

/** Tempo slider position (-1 top .. +1 bottom, Pioneer: down is faster) to speed multiplier. */
export function tempoMultiplier(slider: number, range: TempoRange): number {
  return Math.max(0.01, 1 + slider * range);
}

export function sliderForMultiplier(mult: number, range: TempoRange): number {
  return Math.max(-1, Math.min(1, (mult - 1) / range));
}

export function beatSec(bpm: number): number {
  return 60 / bpm;
}

/** Fractional beat number at a track time (beat 0 = firstBeatSec). */
export function beatAt(sec: number, grid: BeatGrid): number {
  return ((sec - grid.firstBeatSec) * grid.bpm) / 60;
}

export function secAtBeat(beat: number, grid: BeatGrid): number {
  return grid.firstBeatSec + (beat * 60) / grid.bpm;
}

/** Position within the current beat, 0..1. */
export function beatPhase(sec: number, grid: BeatGrid): number {
  const b = beatAt(sec, grid);
  return b - Math.floor(b);
}

/** Snap to the nearest multiple of `beats` on the grid. */
export function quantize(sec: number, grid: BeatGrid | null, beats = 1): number {
  if (!grid || grid.bpm <= 0) return sec;
  const b = beatAt(sec, grid) / beats;
  return Math.max(0, secAtBeat(Math.round(b) * beats, grid));
}

/** Snap down to the previous multiple of `beats` (used to start loops and rolls on the beat). */
export function quantizeDown(sec: number, grid: BeatGrid | null, beats = 1): number {
  if (!grid || grid.bpm <= 0) return sec;
  const b = beatAt(sec, grid) / beats;
  return Math.max(0, secAtBeat(Math.floor(b + 1e-6) * beats, grid));
}

/** 1-based beat-in-bar number, 1..4. */
export function beatInBar(sec: number, grid: BeatGrid): number {
  const b = Math.floor(beatAt(sec, grid)) - grid.downbeat;
  return (((b % 4) + 4) % 4) + 1;
}

/**
 * BEAT SYNC: the tempo multiplier for `follower` to match `leaderBpm`, and the
 * seconds to move the follower so its beat phase matches the leader's.
 */
export function syncTo(
  leaderBpm: number,
  leaderPhase: number,
  followerTrackBpm: number,
  followerPhase: number,
): { multiplier: number; shiftSec: number } {
  let target = leaderBpm;
  // Match half or double time when that is much closer (e.g. 87 vs 174).
  const ratio = leaderBpm / followerTrackBpm;
  if (ratio > 1.5) target = leaderBpm / 2;
  else if (ratio < 0.75) target = leaderBpm * 2;
  const multiplier = target / followerTrackBpm;
  let d = leaderPhase - followerPhase;
  d -= Math.round(d); // -0.5..0.5 beats
  const shiftSec = (d * 60) / followerTrackBpm;
  return { multiplier, shiftSec };
}

/** Knob 0..1 with 0.5 at center. */
export function knobBipolar(v: number): number {
  return Math.max(-1, Math.min(1, (v - 0.5) * 2));
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** TRIM: -inf at 0, 0 dB at center, +9 dB at max. */
export function trimGain(v: number): number {
  if (v <= 0.001) return 0;
  const b = knobBipolar(v);
  return dbToGain(b >= 0 ? b * 9 : b * 60);
}

/** EQ knob: -26 dB at min, 0 at center, +6 dB at max. */
export function eqDb(v: number): number {
  const b = knobBipolar(v);
  return b >= 0 ? b * 6 : b * 26;
}

/** CFX filter: left of center is a low-pass sweep, right is a high-pass sweep. */
export function filterCutoffs(v: number): { lowpassHz: number; highpassHz: number } {
  const b = knobBipolar(v);
  const dead = 0.04;
  if (Math.abs(b) < dead) return { lowpassHz: 22000, highpassHz: 10 };
  const amt = (Math.abs(b) - dead) / (1 - dead);
  if (b < 0) return { lowpassHz: 22000 * Math.pow(120 / 22000, amt), highpassHz: 10 };
  return { lowpassHz: 22000, highpassHz: 10 * Math.pow(9000 / 10, amt) };
}

export function channelFaderGain(v: number): number {
  return Math.max(0, Math.min(1, v)) ** 2;
}

/** Constant-power crossfader. x: 0 = full A (deck 1), 1 = full B (deck 2). */
export function crossfaderGains(x: number): [number, number] {
  const t = Math.max(0, Math.min(1, x));
  return [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2)];
}

/** HEADPHONES MIX: 0 = cue only, 1 = master only, equal power. */
export function headphoneMixGains(v: number): { cue: number; master: number } {
  const [cue, master] = crossfaderGains(v);
  return { cue, master };
}

export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const t = Math.floor((sec * 10) % 10);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${t}`;
}
