import { describe, expect, it } from 'vitest';
import { beatFrame, liveDeck } from './beat-feed';
import { extrapolatePhase } from './protocol';
import { initialState, type ShmeeJayState } from '../state/shmeejay-state';
import type { TrackAnalysis } from '../analysis/analyze';

function withTrack(s: ShmeeJayState, d: 1 | 2, id: string, bpm: number, firstBeatSec: number) {
  s.decks[d].trackId = id;
  s.decks[d].status = 'ready';
  s.analysis[id] = {
    version: 2, durationSec: 300, bpm, firstBeatSec, downbeat: 1,
    phrases: [{ beat: 1, energy: 0.2 }, { beat: 65, energy: 1 }], key: null,
    waveform: { binsPerSec: 150, low: new Uint8Array(), mid: new Uint8Array(), high: new Uint8Array() },
  } as TrackAnalysis;
}

describe('beat feed', () => {
  it('picks the deck the room hears', () => {
    const s = initialState();
    withTrack(s, 1, 'a', 120, 0);
    withTrack(s, 2, 'b', 128, 0);
    const moving = { 1: { sec: 0, moving: true }, 2: { sec: 0, moving: true } };
    s.mixer.crossfader = 0.9;
    expect(liveDeck(s, moving)).toBe(2);
    s.mixer.crossfader = 0.5;
    s.mixer.ch[2].fader = 0.3;
    expect(liveDeck(s, moving)).toBe(1);
    expect(liveDeck(s, { 1: { sec: 0, moving: false }, 2: { sec: 0, moving: false } })).toBeNull();
  });

  it('reports beat, bar, and phrase position', () => {
    const s = initialState();
    withTrack(s, 1, 'a', 120, 0.1);
    s.mixer.ch[2].fader = 0;
    // 120 BPM: beat k at 0.1 + 0.5k. At 35.35 s we're 70.5 beats in.
    const f = beatFrame(s, { 1: { sec: 35.35, moving: true }, 2: { sec: 0, moving: false } }, 1000, [0.5, 0.4, 0.3], 30);
    expect(f.liveDeck).toBe(1);
    expect(f.bpm).toBeCloseTo(120);
    expect(f.beatPhase).toBeCloseTo(0.5);
    // Downbeat is beat 1, so beat 70.5 is 69.5 beats past it: bar phase (69.5 mod 4) / 4.
    expect(f.barPhase).toBeCloseTo(1.5 / 4);
    // Second phrase starts at beat 65.
    expect(f.phraseBeat).toBeCloseTo(5.5);
  });

  it('extrapolates phase at tempo', () => {
    const frame = { at: 0, bpm: 120, beatPhase: 0.75, barPhase: 0.9, phraseBeat: 0, liveDeck: 1 as const, crossfader: 0.5, energy: [0, 0, 0] as [number, number, number], upMs: 0 };
    const p = extrapolatePhase(frame, 250);
    expect(p.beatPhase).toBeCloseTo(0.25);
    expect(p.barPhase).toBeCloseTo(0.025);
  });
});
