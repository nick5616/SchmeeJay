import { describe, expect, it } from 'vitest';
import { LedSender, ledMessages } from './midi-out';
import { initialState } from '../state/shmeejay-state';

describe('FLX4 LEDs', () => {
  it('lights PLAY, SYNC, and the active pad mode', () => {
    const s = initialState();
    s.decks[1].playing = true;
    s.decks[1].status = 'ready';
    s.decks[2].sync = true;
    s.decks[2].padMode = 'beatJump';
    const m = ledMessages(s, { 1: 0, 2: 1 });
    expect(m.get(`${0x90}:${0x0b}`)?.[2]).toBe(0x7f);
    expect(m.get(`${0x91}:${0x0b}`)?.[2]).toBe(0);
    expect(m.get(`${0x91}:${0x58}`)?.[2]).toBe(0x7f);
    expect(m.get(`${0x91}:${0x20}`)?.[2]).toBe(0x7f); // BEAT JUMP button
    expect(m.get(`${0x91}:${0x1b}`)?.[2]).toBe(0); // HOT CUE button
    expect(m.get(`${0x99}:${0x20}`)?.[2]).toBe(0x7f); // beat jump pads are lit
    expect(m.get(`${0xb1}:${0x02}`)?.[2]).toBe(127); // deck 2 level meter
  });

  it('lights hot cue pads only where a cue is set', () => {
    const s = initialState();
    s.library.tracks.t = {
      id: 't', title: 'x', artist: 'y', fileName: 'x.wav', fileSize: 1, source: { kind: 'opfs', name: 'x' },
      addedAt: 0, isOwnTrack: false, hotCues: [{ sec: 1 }, null, null, { sec: 4 }, null, null, null, null],
    };
    s.decks[1].trackId = 't';
    const m = ledMessages(s, { 1: 0, 2: 0 });
    expect([0, 1, 2, 3].map((i) => m.get(`${0x97}:${i}`)?.[2])).toEqual([0x7f, 0, 0, 0x7f]);
    expect(m.get(`${0x98}:${3}`)?.[2]).toBe(0x7f); // SHIFT layer too
  });

  it('sends only changes', () => {
    const sent: number[][] = [];
    const tx = new LedSender((m) => sent.push(m));
    const s = initialState();
    tx.update(ledMessages(s, { 1: 0, 2: 0 }));
    const first = sent.length;
    tx.update(ledMessages(s, { 1: 0, 2: 0 }));
    expect(sent.length).toBe(first);
    s.beatFx.on = true;
    tx.update(ledMessages(s, { 1: 0, 2: 0 }));
    expect(sent.slice(first)).toEqual([[0x94, 0x47, 0x7f], [0x94, 0x43, 0x7f]]);
  });
});
