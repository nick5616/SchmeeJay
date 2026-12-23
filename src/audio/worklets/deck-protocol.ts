// Messages between the main thread and the deck AudioWorklet.
// This file is imported by both sides, so it must not touch DOM or worklet globals.

/** Layout of the per-deck clock the worklet writes every render quantum. */
export const CLOCK = {
  /** Heard playback position, in source frames. */
  POSITION: 0,
  /** 1 while audio is moving (playing or scratching), else 0. */
  MOVING: 1,
  /** Source frames advanced per output frame (signed). */
  SPEED: 2,
  /** AudioContext time (seconds) at the start of the quantum that wrote this. */
  CONTEXT_TIME: 3,
  /** Track length in source frames. */
  LENGTH: 4,
  /** Track sample rate. */
  SAMPLE_RATE: 5,
  /** 1 while the transport is in play state (even during a brake or scratch). */
  PLAYING: 6,
  /** Increments on every write. */
  SEQ: 7,
  SIZE: 8,
} as const;

export type DeckCommand =
  | { type: 'clock'; buffer: SharedArrayBuffer }
  | { type: 'load'; left: Float32Array; right: Float32Array; length: number; sampleRate: number }
  | { type: 'unload' }
  | { type: 'play' }
  | { type: 'pause' }
  /** Jump to a frame with a short crossfade. */
  | { type: 'seek'; frame: number }
  /** Move by this many frames from wherever the playhead is when the message arrives (keeps phase). */
  | { type: 'shift'; frames: number }
  /** Tempo multiplier, 1 = original speed. */
  | { type: 'tempo'; value: number }
  | { type: 'masterTempo'; on: boolean }
  | { type: 'keyShift'; semitones: number }
  /** Add a temporary speed offset that decays back to zero (pitch bend / nudge). */
  | { type: 'bend'; amount: number }
  /** Top of the jog touched (vinyl mode): playback follows the platter. */
  | { type: 'scratch'; on: boolean }
  /** Move the platter by this many source frames (scratch or paused scrub). */
  | { type: 'jog'; frames: number }
  | { type: 'loop'; active: boolean; start: number; end: number; jump: boolean }
  /** Slip effects: the audible position does something else while a shadow position keeps time. */
  | { type: 'roll'; on: boolean; start?: number; length?: number }
  | { type: 'reverse'; on: boolean }
  | { type: 'brake'; seconds: number }
  | { type: 'trans'; on: boolean; beats?: number }
  | { type: 'grid'; bpm: number; firstBeatSec: number };

export type DeckReport =
  | { type: 'clock'; values: number[] }
  | { type: 'ended' }
  | { type: 'stopped' };
