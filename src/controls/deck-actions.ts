// What the deck controls do: transport, cues, loops, sync, pads, loading.
// Called by the control handlers; reads time from the engine, settings from the store.
import { getEngine, deckGrid, effectiveTempo, masterDeck, deckBpm } from '../audio/engine';
import {
  beatPhase,
  nextTempoRange,
  quantize,
  quantizeDown,
  sliderForMultiplier,
  syncTo,
  type BeatGrid,
} from '../audio/beats';
import type { DeckCommand } from '../audio/worklets/deck-protocol';
import { decodeBytes } from '../audio/decode';
import { ensureAnalysis } from '../analysis/client';
import { getState, update, toast, useStore, deckTrack, type PadMode } from '../state/shmeejay-state';
import { saveAnalysis, saveTrack } from '../library/db';
import { trackFile } from '../library/files';
import { importFile } from '../library/library';
import { HOT_CUE_COUNT, MEMORY_CUE_LIMIT, type MemoryCue, type Track } from '../library/types';
import { TAP_MIN, addMemoryCue, adjacentMemoryCue, gridFromTaps, memoryCueAt } from './cue-math';
import type { DeckId } from './registry';

/** Seconds of audio per jog revolution: a 33 1/3 rpm platter. */
export const SEC_PER_REV = 1.8;
const BEND_PER_REV = 0.6;
const SEARCH_SEC_PER_REV = 12;
const LOOP_ADJUST_SEC_PER_REV = 0.25;
const FALLBACK_BPM = 120;

export const BEAT_JUMP_PADS = [-1, 1, -2, 2, -4, 4, -8, 8];
export const BEAT_LOOP_PADS = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
/** Keyboard mode: bottom row (pads 5-8) is the root and up; top row continues. */
export const KEYBOARD_SEMITONES = [4, 5, 6, 7, 0, 1, 2, 3];
export const KEY_SHIFT_PADS = [0, 1, 2, 3, -3, -2, -1, 0];

export type PadFx =
  | { kind: 'roll'; beats: number }
  | { kind: 'trans'; beats: number }
  | { kind: 'brake'; beats: number }
  | { kind: 'reverse' };

export const PAD_FX: Record<'padFx1' | 'padFx2', PadFx[]> = {
  padFx1: [
    { kind: 'roll', beats: 1 / 16 }, { kind: 'roll', beats: 1 / 8 }, { kind: 'roll', beats: 1 / 4 }, { kind: 'roll', beats: 1 / 2 },
    { kind: 'roll', beats: 1 }, { kind: 'trans', beats: 1 / 4 }, { kind: 'trans', beats: 1 / 2 }, { kind: 'brake', beats: 1 },
  ],
  padFx2: [
    { kind: 'roll', beats: 2 }, { kind: 'roll', beats: 4 }, { kind: 'trans', beats: 1 / 8 }, { kind: 'trans', beats: 1 },
    { kind: 'reverse' }, { kind: 'brake', beats: 1 / 2 }, { kind: 'brake', beats: 2 }, { kind: 'brake', beats: 4 },
  ],
};

function send(d: DeckId, cmd: DeckCommand) {
  getEngine()?.decks[d].send(cmd);
}

export function position(d: DeckId): number {
  return getEngine()?.decks[d].position().sec ?? 0;
}

function sr(d: DeckId): number {
  return getEngine()?.decks[d].sampleRate() ?? 44100;
}

function grid(d: DeckId): BeatGrid | null {
  return deckGrid(getState(), d);
}

/** Track-time length of one beat on this deck. */
function beatLen(d: DeckId): number {
  return 60 / (grid(d)?.bpm ?? FALLBACK_BPM);
}

function q(d: DeckId, sec: number): number {
  return getState().decks[d].quantize ? quantize(sec, grid(d)) : sec;
}

export function seek(d: DeckId, sec: number) {
  send(d, { type: 'seek', frame: Math.max(0, sec) * sr(d) });
}

/** Move relative to wherever the deck is when the command lands, so beat phase is kept exactly. */
export function shiftBy(d: DeckId, sec: number) {
  send(d, { type: 'shift', frames: sec * sr(d) });
}

function hasTrack(d: DeckId): boolean {
  return getState().decks[d].status === 'ready';
}

function saveTrackPatch(d: DeckId, patch: Partial<Track>) {
  const t = deckTrack(getState(), d);
  if (!t) return;
  const next = { ...t, ...patch };
  update((s) => {
    s.library.tracks[t.id] = next;
  });
  void saveTrack(next);
}

// ---- Transport ----

export function play(d: DeckId) {
  if (!hasTrack(d)) return;
  send(d, { type: 'play' });
  update((s) => {
    s.decks[d].playing = true;
    s.decks[d].previewSource = null;
  });
}

export function pause(d: DeckId) {
  send(d, { type: 'pause' });
  update((s) => {
    s.decks[d].playing = false;
  });
}

export function playPress(d: DeckId, shift: boolean) {
  if (!hasTrack(d)) return;
  if (shift) {
    // Stutter: back to the cue point and keep playing.
    seek(d, getState().decks[d].cuePointSec);
    play(d);
    return;
  }
  const deck = getState().decks[d];
  if (deck.previewSource !== null) {
    // PLAY while holding CUE or a hot cue: keep playing after release.
    update((s) => {
      s.decks[d].previewSource = null;
      s.decks[d].playing = true;
    });
    return;
  }
  if (deck.playing) pause(d);
  else play(d);
}

export function cuePress(d: DeckId, shift: boolean) {
  if (!hasTrack(d)) return;
  const deck = getState().decks[d];
  if (shift) {
    seek(d, 0);
    return;
  }
  if (deck.playing) {
    pause(d);
    seek(d, deck.cuePointSec);
    return;
  }
  const here = position(d);
  if (Math.abs(here - deck.cuePointSec) > 0.02) {
    const cue = q(d, here);
    update((s) => {
      s.decks[d].cuePointSec = cue;
    });
    seek(d, cue);
    saveTrackPatch(d, { cuePointSec: cue });
    return;
  }
  // At the cue point: preview while held.
  send(d, { type: 'play' });
  update((s) => {
    s.decks[d].playing = true;
    s.decks[d].previewSource = 'cue';
  });
}

export function cueRelease(d: DeckId) {
  const deck = getState().decks[d];
  if (deck.previewSource !== 'cue') return;
  pause(d);
  seek(d, deck.cuePointSec);
  update((s) => {
    s.decks[d].previewSource = null;
  });
}

// ---- Tempo and sync ----

export function setTempoSlider(d: DeckId, slider: number) {
  update((s) => {
    s.decks[d].tempoSlider = Math.max(-1, Math.min(1, slider));
  });
  followLeader(d === 1 ? 2 : 1);
}

export function cycleTempoRange(d: DeckId) {
  update((s) => {
    s.decks[d].tempoRange = nextTempoRange(s.decks[d].tempoRange);
  });
  followLeader(d === 1 ? 2 : 1);
}

export function setMaster(d: DeckId) {
  update((s) => {
    s.decks[d].isMaster = true;
    s.decks[d === 1 ? 2 : 1].isMaster = false;
  });
  toast(`Deck ${d} is the master.`);
}

/** BEAT SYNC: toggle sync to the other deck. */
export function toggleSync(d: DeckId) {
  const s = getState();
  const deck = s.decks[d];
  if (deck.sync) {
    // Leave sync where it is: move the slider to the synced speed.
    const mult = deck.syncTempo;
    update((st) => {
      st.decks[d].sync = false;
      st.decks[d].tempoSlider = sliderForMultiplier(mult, st.decks[d].tempoRange);
    });
    followLeader(d === 1 ? 2 : 1);
    return;
  }
  const leader: DeckId = d === 1 ? 2 : 1;
  const leaderGrid = grid(leader);
  const myGrid = grid(d);
  if (!leaderGrid || !myGrid || !hasTrack(leader)) {
    toast(myGrid ? 'Load and analyze a track on the other deck to sync to.' : 'This track has no beat grid yet.');
    return;
  }
  const leaderBpm = deckBpm(s, leader);
  const r = syncTo(leaderBpm, beatPhase(position(leader), leaderGrid), myGrid.bpm, beatPhase(position(d), myGrid));
  update((st) => {
    st.decks[d].sync = true;
    st.decks[d].syncTempo = r.multiplier;
    if (!st.decks[1].isMaster && !st.decks[2].isMaster) st.decks[leader].isMaster = true;
  });
  if (s.decks[d].playing && s.decks[leader].playing) shiftBy(d, r.shiftSec);
}

/** Keep a synced deck at its leader's tempo after the leader changes speed. */
function followLeader(follower: DeckId) {
  const s = getState();
  if (!s.decks[follower].sync) return;
  const leader: DeckId = follower === 1 ? 2 : 1;
  const myGrid = grid(follower);
  const leaderBpm = deckBpm(s, leader);
  if (!myGrid || leaderBpm <= 0) return;
  const r = syncTo(leaderBpm, 0, myGrid.bpm, 0);
  update((st) => {
    st.decks[follower].syncTempo = r.multiplier;
  });
}

// ---- Jog ----

export function jogTouch(d: DeckId, on: boolean) {
  const deck = getState().decks[d];
  if (deck.loopAdjust) return;
  if (!deck.vinyl) return;
  send(d, { type: 'scratch', on });
}

let scratching: Record<DeckId, boolean> = { 1: false, 2: false };
export function setScratching(d: DeckId, on: boolean) {
  scratching = { ...scratching, [d]: on };
  jogTouch(d, on);
}

export function jogTurn(d: DeckId, revs: number, zone: 'top' | 'side', shift: boolean) {
  const deck = getState().decks[d];
  if (!hasTrack(d)) return;
  if (deck.loopAdjust && deck.loop.active && deck.loop.inSec !== null && deck.loop.outSec !== null) {
    const delta = revs * LOOP_ADJUST_SEC_PER_REV;
    const loop = { ...deck.loop };
    if (deck.loopAdjust === 'in') loop.inSec = Math.max(0, Math.min(loop.outSec! - 0.01, loop.inSec! + delta));
    else loop.outSec = Math.max(loop.inSec! + 0.01, loop.outSec! + delta);
    setLoop(d, loop, false);
    return;
  }
  if (shift) {
    shiftBy(d, revs * SEARCH_SEC_PER_REV);
    return;
  }
  if (zone === 'top' && deck.vinyl && scratching[d]) {
    send(d, { type: 'jog', frames: revs * SEC_PER_REV * sr(d) });
    return;
  }
  if (deck.playing) send(d, { type: 'bend', amount: revs * BEND_PER_REV });
  else send(d, { type: 'jog', frames: revs * SEC_PER_REV * sr(d) });
}

export function nudge(d: DeckId, amount: number) {
  send(d, { type: 'bend', amount });
}

// ---- Loops ----

function setLoop(d: DeckId, loop: { active: boolean; inSec: number | null; outSec: number | null }, jump: boolean) {
  update((s) => {
    s.decks[d].loop = loop;
  });
  const rate = sr(d);
  send(d, {
    type: 'loop',
    active: loop.active && loop.inSec !== null && loop.outSec !== null,
    start: (loop.inSec ?? 0) * rate,
    end: (loop.outSec ?? 0) * rate,
    jump,
  });
}

const loopInTimers: Partial<Record<DeckId, number>> = {};

export function loopInPress(d: DeckId, shift: boolean) {
  if (!hasTrack(d)) return;
  if (shift) {
    toggleLoopAdjust(d, 'in');
    return;
  }
  const inSec = q(d, position(d));
  setLoop(d, { active: false, inSec, outSec: null }, false);
  // Hold IN for a second: 4-beat loop from the in point.
  loopInTimers[d] = window.setTimeout(() => {
    setLoop(d, { active: true, inSec, outSec: inSec + 4 * beatLen(d) }, false);
  }, 1000);
}

export function loopInRelease(d: DeckId) {
  window.clearTimeout(loopInTimers[d]);
}

export function loopOutPress(d: DeckId, shift: boolean) {
  if (!hasTrack(d)) return;
  if (shift) {
    toggleLoopAdjust(d, 'out');
    return;
  }
  const loop = getState().decks[d].loop;
  if (loop.inSec === null) return;
  const out = q(d, position(d));
  if (out <= loop.inSec + 0.01) return;
  setLoop(d, { active: true, inSec: loop.inSec, outSec: out }, false);
}

function toggleLoopAdjust(d: DeckId, which: 'in' | 'out') {
  const deck = getState().decks[d];
  if (!deck.loop.active) return;
  update((s) => {
    s.decks[d].loopAdjust = deck.loopAdjust === which ? null : which;
  });
}

export function reloopExit(d: DeckId, shift: boolean) {
  const loop = getState().decks[d].loop;
  if (shift) {
    if (loop.inSec === null || loop.outSec === null) return;
    setLoop(d, { ...loop, active: true }, true);
    pause(d);
    return;
  }
  if (loop.active) {
    setLoop(d, { ...loop, active: false }, false);
    update((s) => {
      s.decks[d].loopAdjust = null;
    });
  } else if (loop.inSec !== null && loop.outSec !== null) {
    setLoop(d, { ...loop, active: true }, true);
  }
}

/**
 * CUE/LOOP CALL ◀ ▶. Looping: halve or double the loop. Otherwise: call the
 * previous or next memory cue or loop. SHIFT + ◀ deletes the memory cue at the
 * playhead; SHIFT + ▶ saves one (the active loop as a memory loop).
 */
export function loopCall(d: DeckId, dir: -1 | 1, shift: boolean) {
  if (!hasTrack(d)) return;
  const deck = getState().decks[d];
  if (shift) {
    if (dir > 0) memorize(d);
    else deleteMemory(d);
    return;
  }
  if (deck.loop.active && deck.loop.inSec !== null && deck.loop.outSec !== null) {
    const len = deck.loop.outSec - deck.loop.inSec;
    const next = dir < 0 ? len / 2 : len * 2;
    if (next < 0.01) return;
    setLoop(d, { ...deck.loop, outSec: deck.loop.inSec + next }, false);
    return;
  }
  const list = deckTrack(getState(), d)?.memoryCues ?? [];
  if (!list.length) {
    toast('No memory cues on this track. SHIFT + CUE/LOOP CALL ▶ saves one.');
    return;
  }
  const cue = adjacentMemoryCue(list, heardPosition(d), dir);
  if (cue) callMemory(d, cue);
}

function callMemory(d: DeckId, cue: MemoryCue) {
  const playing = getState().decks[d].playing;
  if (cue.endSec !== undefined) setLoop(d, { active: true, inSec: cue.sec, outSec: cue.endSec }, false);
  seek(d, cue.sec);
  // Paused: the called cue becomes the cue point, as on the hardware.
  if (!playing) update((s) => void (s.decks[d].cuePointSec = cue.sec));
}

function memorize(d: DeckId) {
  const track = deckTrack(getState(), d);
  if (!track) return;
  const deck = getState().decks[d];
  const loop = deck.loop;
  const cue: MemoryCue =
    loop.active && loop.inSec !== null && loop.outSec !== null
      ? { sec: loop.inSec, endSec: loop.outSec }
      : { sec: deck.playing ? q(d, heardPosition(d)) : position(d) };
  const r = addMemoryCue(track.memoryCues ?? [], cue, MEMORY_CUE_LIMIT);
  if (r.result === 'full') {
    toast(`This track has ${MEMORY_CUE_LIMIT} memory cues. Delete one first (SHIFT + CUE/LOOP CALL ◀).`);
    return;
  }
  if (r.result === 'duplicate') return;
  saveTrackPatch(d, { memoryCues: r.list });
  toast(cue.endSec !== undefined ? 'Memory loop saved.' : 'Memory cue saved.');
}

function deleteMemory(d: DeckId) {
  const track = deckTrack(getState(), d);
  const list = track?.memoryCues ?? [];
  const deck = getState().decks[d];
  const loopIn = deck.loop.active ? deck.loop.inSec : null;
  const target =
    (loopIn !== null && list.find((c) => c.endSec !== undefined && Math.abs(c.sec - loopIn) < 0.01)) ||
    memoryCueAt(list, heardPosition(d), deck.playing ? 0.5 : 0.05);
  if (!target) {
    toast('Call a memory cue first (CUE/LOOP CALL ◀ ▶), then SHIFT + ◀ deletes it.');
    return;
  }
  saveTrackPatch(d, { memoryCues: list.filter((c) => c !== target) });
  toast(target.endSec !== undefined ? 'Memory loop deleted.' : 'Memory cue deleted.');
}

/** Where the deck is as heard: the worklet runs ahead of the speakers by the output latency. */
function heardPosition(d: DeckId): number {
  const engine = getEngine();
  const p = engine?.decks[d].position();
  if (!engine || !p) return 0;
  if (!p.moving) return p.sec;
  const latency = Math.max(0, engine.ctx.currentTime - engine.heardTime());
  return Math.max(0, p.sec - latency * p.speed);
}

// ---- Beat tap (SHIFT + channel CUE) ----

const taps: Record<DeckId, { at: number; heard: number; trackId: string }[]> = { 1: [], 2: [] };
const TAP_RESET_MS = 2000;
const TAP_KEEP = 16;

/** Tap along with the beat: from four taps on, the track's BPM and grid follow the taps. */
export function tapBeat(d: DeckId) {
  const deck = getState().decks[d];
  const track = deckTrack(getState(), d);
  if (!track || deck.status !== 'ready') return;
  if (!deck.playing) {
    toast('Play the track, then tap SHIFT + CUE on the beat.');
    return;
  }
  const now = performance.now();
  const list = taps[d];
  const last = list[list.length - 1];
  if (last && (now - last.at > TAP_RESET_MS || last.trackId !== track.id)) list.length = 0;
  list.push({ at: now, heard: heardPosition(d), trackId: track.id });
  if (list.length > TAP_KEEP) list.shift();
  if (list.length < TAP_MIN) {
    toast(`Tap ${TAP_MIN - list.length} more…`);
    return;
  }
  const g = gridFromTaps(list.map((t) => t.heard));
  const a = getState().analysis[track.id];
  if (!g || !a || typeof a !== 'object') {
    toast('Those taps were too uneven. Tap on every beat.');
    return;
  }
  const next = { ...a, bpm: g.bpm, firstBeatSec: g.firstBeatSec };
  update((s) => {
    s.analysis[track.id] = next;
    const t = s.library.tracks[track.id];
    if (t) t.bpm = g.bpm;
  });
  void saveAnalysis(track.id, next);
  const t = getState().library.tracks[track.id];
  if (t) void saveTrack(t);
  followLeader(d === 1 ? 2 : 1);
  toast(`Deck ${d}: ${g.bpm.toFixed(1)} BPM from ${list.length} taps.`);
}

export function jumpBeats(d: DeckId, beats: number) {
  const delta = beats * beatLen(d);
  const deck = getState().decks[d];
  if (deck.loop.active && deck.loop.inSec !== null && deck.loop.outSec !== null) {
    setLoop(d, { active: true, inSec: deck.loop.inSec + delta, outSec: deck.loop.outSec + delta }, false);
  }
  shiftBy(d, delta);
}

// ---- Pads ----

export function setPadMode(d: DeckId, button: 'hotCue' | 'padFx1' | 'beatJump' | 'sampler', shift: boolean) {
  const modes: Record<typeof button, [PadMode, PadMode]> = {
    hotCue: ['hotCue', 'keyboard'],
    padFx1: ['padFx1', 'padFx2'],
    beatJump: ['beatJump', 'beatLoop'],
    sampler: ['sampler', 'keyShift'],
  };
  update((s) => {
    s.decks[d].padMode = modes[button][shift ? 1 : 0];
  });
}

export function padPress(d: DeckId, i: number, shift: boolean) {
  const deck = getState().decks[d];
  update((s) => {
    if (!s.decks[d].heldPads.includes(i)) s.decks[d].heldPads.push(i);
  });
  if (deck.padMode === 'sampler') {
    const sampler = getEngine()?.sampler;
    if (shift) sampler?.stop(i);
    else sampler?.play(i);
    return;
  }
  if (!hasTrack(d)) return;
  switch (deck.padMode) {
    case 'hotCue':
      return hotCuePress(d, i, shift);
    case 'beatJump':
      if (shift && i === 6) {
        update((s) => {
          s.decks[d].beatJumpScale = Math.max(1 / 16, s.decks[d].beatJumpScale / 16);
        });
      } else if (shift && i === 7) {
        update((s) => {
          s.decks[d].beatJumpScale = Math.min(16, s.decks[d].beatJumpScale * 16);
        });
      } else jumpBeats(d, BEAT_JUMP_PADS[i] * deck.beatJumpScale);
      return;
    case 'beatLoop':
      return beatLoop(d, BEAT_LOOP_PADS[i]);
    case 'padFx1':
    case 'padFx2':
      return padFxPress(d, PAD_FX[deck.padMode][i]);
    case 'keyboard': {
      const st = KEYBOARD_SEMITONES[i] - (shift ? 8 : 0);
      setKeyShift(d, st);
      const cue = deckTrack(getState(), d)?.hotCues.find((c) => c) ?? { sec: deck.cuePointSec };
      seek(d, cue.sec);
      if (!deck.playing) play(d);
      return;
    }
    case 'keyShift':
      if (shift) setKeyShift(d, deck.keyShift + (i < 4 ? i + 1 : -(i - 3)));
      else setKeyShift(d, KEY_SHIFT_PADS[i]);
      return;
  }
}

export function padRelease(d: DeckId, i: number) {
  const deck = getState().decks[d];
  update((s) => {
    s.decks[d].heldPads = s.decks[d].heldPads.filter((p) => p !== i);
  });
  if (deck.padMode === 'hotCue' && deck.previewSource === i) {
    const cue = deckTrack(getState(), d)?.hotCues[i];
    pause(d);
    if (cue) seek(d, cue.sec);
    update((s) => {
      s.decks[d].previewSource = null;
    });
  }
  if (deck.padMode === 'padFx1' || deck.padMode === 'padFx2') {
    const fx = PAD_FX[deck.padMode][i];
    if (fx.kind === 'roll') send(d, { type: 'roll', on: false });
    if (fx.kind === 'trans') send(d, { type: 'trans', on: false });
    if (fx.kind === 'reverse') send(d, { type: 'reverse', on: false });
  }
}

function hotCuePress(d: DeckId, i: number, shift: boolean) {
  const track = deckTrack(getState(), d);
  if (!track) return;
  const cues = track.hotCues.length === HOT_CUE_COUNT ? [...track.hotCues] : Array.from({ length: HOT_CUE_COUNT }, (_, k) => track.hotCues[k] ?? null);
  if (shift) {
    cues[i] = null;
    saveTrackPatch(d, { hotCues: cues });
    return;
  }
  const cue = cues[i];
  if (!cue) {
    cues[i] = { sec: q(d, position(d)) };
    saveTrackPatch(d, { hotCues: cues });
    return;
  }
  seek(d, cue.sec);
  if (!getState().decks[d].playing) {
    send(d, { type: 'play' });
    update((s) => {
      s.decks[d].playing = true;
      s.decks[d].previewSource = i;
    });
  }
}

function beatLoop(d: DeckId, beats: number) {
  const deck = getState().decks[d];
  const len = beats * beatLen(d);
  if (deck.loop.active && deck.loop.inSec !== null && deck.loop.outSec !== null && Math.abs(deck.loop.outSec - deck.loop.inSec - len) < 1e-3) {
    setLoop(d, { ...deck.loop, active: false }, false);
    return;
  }
  const here = position(d);
  const start = deck.quantize ? quantizeDown(here, grid(d), Math.min(1, beats)) : here;
  setLoop(d, { active: true, inSec: start, outSec: start + len }, false);
}

function padFxPress(d: DeckId, fx: PadFx) {
  const deck = getState().decks[d];
  if (!deck.playing) return;
  const rate = sr(d);
  switch (fx.kind) {
    case 'roll': {
      const len = fx.beats * beatLen(d);
      const start = quantizeDown(position(d), grid(d), Math.min(1, fx.beats));
      send(d, { type: 'roll', on: true, start: start * rate, length: len * rate });
      return;
    }
    case 'trans':
      send(d, { type: 'trans', on: true, beats: fx.beats });
      return;
    case 'brake':
      send(d, { type: 'brake', seconds: (fx.beats * beatLen(d)) / effectiveTempo(getState(), d) });
      return;
    case 'reverse':
      send(d, { type: 'reverse', on: true });
      return;
  }
}

export function setKeyShift(d: DeckId, semitones: number) {
  update((s) => {
    s.decks[d].keyShift = Math.max(-12, Math.min(12, semitones));
  });
}

// ---- Loading ----

const loadTokens: Record<DeckId, number> = { 1: 0, 2: 0 };
/** Bumped by every load request, so the latest request wins even while an earlier one is still reading its file. */
const loadRequests: Record<DeckId, number> = { 1: 0, 2: 0 };

function resetDeckForTrack(d: DeckId, track: Track) {
  update((s) => {
    const deck = s.decks[d];
    deck.trackId = track.id;
    deck.status = 'loading';
    deck.error = undefined;
    deck.playing = false;
    deck.previewSource = null;
    deck.sync = false;
    deck.keyShift = 0;
    deck.cuePointSec = track.cuePointSec ?? 0;
    deck.loop = { active: false, inSec: null, outSec: null };
    deck.loopAdjust = null;
    deck.heldPads = [];
  });
}

async function loadBytes(d: DeckId, track: Track, bytes: ArrayBuffer, autoplay: boolean, after?: () => void) {
  const engine = getEngine();
  if (!engine) throw new Error('Audio is not started.');
  const token = ++loadTokens[d];
  resetDeckForTrack(d, track);
  try {
    const pcm = await decodeBytes(engine.ctx, bytes);
    if (token !== loadTokens[d]) return;
    engine.decks[d].load(pcm);
    update((s) => {
      s.decks[d].status = 'ready';
    });
    void ensureAnalysis(track.id, pcm);
    if (after) {
      after();
      return;
    }
    const cue = getState().decks[d].cuePointSec;
    if (cue > 0) seek(d, cue);
    if (autoplay) play(d);
  } catch (err) {
    if (token !== loadTokens[d]) return;
    update((s) => {
      s.decks[d].status = 'error';
      s.decks[d].error = (err as Error).message;
    });
    toast((err as Error).message);
  }
}

export async function loadTrack(d: DeckId, trackId: string) {
  const s = getState();
  const track = s.library.tracks[trackId];
  if (!track) return;
  if (s.decks[d].playing) {
    toast(`Deck ${d} is playing. Pause it before loading.`);
    return;
  }
  try {
    const req = ++loadRequests[d];
    const bytes = await (await trackFile(track)).arrayBuffer();
    if (req !== loadRequests[d]) return;
    await loadBytes(d, track, bytes, false);
  } catch (err) {
    toast((err as Error).message);
  }
}

/**
 * Instant doubles (LOAD pressed twice): load the other deck's track here at the
 * same position, tempo, key, and loop, playing if it plays.
 */
export async function instantDouble(d: DeckId) {
  const other: DeckId = d === 1 ? 2 : 1;
  const s = getState();
  const track = deckTrack(s, other);
  if (!track || s.decks[other].status !== 'ready') {
    toast(`Load a track on deck ${other} first to double it.`);
    return;
  }
  if (s.decks[d].playing) {
    toast(`Deck ${d} is playing. Pause it before loading.`);
    return;
  }
  try {
    const req = ++loadRequests[d];
    const bytes = await (await trackFile(track)).arrayBuffer();
    if (req !== loadRequests[d]) return;
    await loadBytes(d, track, bytes, false, () => copyDeck(other, d));
  } catch (err) {
    toast((err as Error).message);
  }
}

function copyDeck(from: DeckId, to: DeckId) {
  const s = getState();
  const src = s.decks[from];
  const tempo = effectiveTempo(s, from);
  const range = Math.abs(tempo - 1) > src.tempoRange + 1e-9 ? 1 : src.tempoRange;
  update((st) => {
    const t = st.decks[to];
    t.tempoRange = range;
    t.tempoSlider = sliderForMultiplier(tempo, range);
    t.keyShift = src.keyShift;
    t.masterTempo = src.masterTempo;
    t.cuePointSec = src.cuePointSec;
  });
  if (src.loop.inSec !== null) setLoop(to, { ...src.loop }, false);
  const engine = getEngine();
  if (!engine) return;
  seek(to, engine.decks[from].position().sec);
  if (!src.playing) return;
  play(to);
  // The seek lands a render quantum after it was read: line the two up once both run.
  window.setTimeout(() => {
    const a = engine.decks[from].position();
    const b = engine.decks[to].position();
    if (!a.moving || !b.moving) return;
    const diff = a.sec - b.sec;
    if (Math.abs(diff) > 0.0005 && Math.abs(diff) < 1) shiftBy(to, diff);
  }, 150);
}

/** A file dropped on a deck: import it and play it right away. */
export async function loadFile(d: DeckId, file: File) {
  if (getState().decks[d].playing) {
    toast(`Deck ${d} is playing. Pause it before loading.`);
    return;
  }
  try {
    const req = ++loadRequests[d];
    const { track, bytes } = await importFile(file);
    if (req !== loadRequests[d]) return;
    await loadBytes(d, track, bytes, true);
  } catch (err) {
    toast(`Could not load ${file.name}: ${(err as Error).message}`);
  }
}

// ---- Keep the worklets in step with the store ----

const lastSent: Record<DeckId, { tempo: number; mt: boolean; key: number; grid: string }> = {
  1: { tempo: NaN, mt: false, key: 0, grid: '' },
  2: { tempo: NaN, mt: false, key: 0, grid: '' },
};

export function bindDecksToEngine() {
  const engine = getEngine();
  if (!engine) return;
  for (const d of [1, 2] as const) {
    engine.decks[d].on({
      ended: () => update((s) => void (s.decks[d].playing = false)),
      stopped: () => update((s) => void (s.decks[d].playing = false)),
    });
  }
  const sync = () => {
    const s = getState();
    for (const d of [1, 2] as const) {
      const last = lastSent[d];
      const tempo = effectiveTempo(s, d);
      if (tempo !== last.tempo) send(d, { type: 'tempo', value: (last.tempo = tempo) });
      if (s.decks[d].masterTempo !== last.mt) send(d, { type: 'masterTempo', on: (last.mt = s.decks[d].masterTempo) });
      if (s.decks[d].keyShift !== last.key) send(d, { type: 'keyShift', semitones: (last.key = s.decks[d].keyShift) });
      const g = deckGrid(s, d);
      const key = g ? `${s.decks[d].trackId}:${g.bpm}:${g.firstBeatSec}` : '';
      if (g && key !== last.grid) {
        last.grid = key;
        send(d, { type: 'grid', bpm: g.bpm, firstBeatSec: g.firstBeatSec });
      }
    }
  };
  useStore.subscribe((s) => [s.decks, s.analysis] as const, sync, {
    equalityFn: (a, b) => a[0] === b[0] && a[1] === b[1],
  });
  sync();
}

export { masterDeck };
