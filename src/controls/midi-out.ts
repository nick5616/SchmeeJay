// LED feedback to the real DDJ-FLX4: button and pad lights follow the app,
// channel level meters show the deck levels, and a keep-alive SysEx keeps the
// controller in "software connected" mode. Message numbers come from the Mixxx
// DDJ-FLX4 mapping (see docs/flx4-controls.md).
import type { DeckId } from './registry';
import type { PadMode, ShmeeJayState } from '../state/shmeejay-state';
import { controlLit } from '../ui/control-values';
import { padInfo } from '../ui/pad-info';

/** Pad note base per pad mode; pad i is base + i. */
export const PAD_MODE_NOTE: Record<PadMode, number> = {
  hotCue: 0x00,
  padFx1: 0x10,
  beatJump: 0x20,
  sampler: 0x30,
  keyboard: 0x40,
  padFx2: 0x50,
  beatLoop: 0x60,
  keyShift: 0x70,
};

const MODE_BUTTON_NOTE: Record<PadMode, number> = {
  hotCue: 0x1b,
  keyboard: 0x69,
  padFx1: 0x1e,
  padFx2: 0x6b,
  beatJump: 0x20,
  beatLoop: 0x6d,
  sampler: 0x22,
  keyShift: 0x6f,
};

/** Reverse-engineered by the Mixxx project; rekordbox sends it about every 200 ms. */
export const KEEP_ALIVE = [0xf0, 0x00, 0x40, 0x05, 0x00, 0x00, 0x04, 0x05, 0x00, 0x50, 0x02, 0xf7];

const ON = 0x7f;
const ALWAYS_LIT = new Set<PadMode>(['beatJump', 'padFx1', 'padFx2', 'sampler']);

/**
 * Every LED's wanted state as MIDI messages, keyed by "status:data1".
 * `levels` are the channel meter levels, 0..1.
 */
export function ledMessages(s: ShmeeJayState, levels: Record<DeckId, number>): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>();
  const put = (status: number, note: number, on: boolean | number) => {
    const v = typeof on === 'number' ? on : on ? ON : 0;
    out.set(`${status}:${note}`, [status, note, v]);
  };
  for (const d of [1, 2] as const) {
    const st = 0x90 + d - 1;
    const deck = s.decks[d];
    const lit = (name: string) => controlLit(s, `deck${d}.${name}` as never);
    put(st, 0x0b, lit('play'));
    put(st, 0x47, lit('play'));
    put(st, 0x0c, lit('cue'));
    put(st, 0x48, lit('cue'));
    put(st, 0x58, deck.sync);
    put(st, 0x54, s.mixer.ch[d].cue);
    for (const note of [0x10, 0x4c]) put(st, note, lit('loopIn'));
    for (const note of [0x11, 0x4e]) put(st, note, lit('loopOut'));
    for (const note of [0x4d, 0x50]) put(st, note, lit('reloopExit'));
    for (const [mode, note] of Object.entries(MODE_BUTTON_NOTE)) put(st, note, deck.padMode === mode);
    // Pads light on both the plain and SHIFT channels for the active mode only.
    const padStatus = 0x97 + (d - 1) * 2;
    for (const [mode, base] of Object.entries(PAD_MODE_NOTE)) {
      for (let i = 0; i < 8; i++) {
        let on = false;
        if (mode === deck.padMode) {
          // Pads that always do something stay lit; cue, loop, and key pads show their state.
          on = ALWAYS_LIT.has(deck.padMode) || !padInfo(s, d, i).dim || deck.heldPads.includes(i);
        }
        put(padStatus, base + i, on);
        put(padStatus + 1, base + i, on);
      }
    }
    put(0xb0 + d - 1, 0x02, Math.round(Math.max(0, Math.min(1, levels[d])) * 127));
  }
  put(0x94, 0x47, s.beatFx.on);
  put(0x94, 0x43, s.beatFx.on);
  return out;
}

/** Sends only what changed since the last call. */
export class LedSender {
  private last = new Map<string, number>();
  constructor(private send: (msg: number[]) => void) {}

  update(wanted: Map<string, [number, number, number]>) {
    for (const [key, msg] of wanted) {
      if (this.last.get(key) === msg[2]) continue;
      this.last.set(key, msg[2]);
      this.send(msg);
    }
  }

  reset() {
    this.last.clear();
  }
}
