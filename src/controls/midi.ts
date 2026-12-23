// Web MIDI input for the real DDJ-FLX4. Messages become the same ControlEvents
// the on-screen replica sends. Message numbers come from the Mixxx DDJ-FLX4
// mapping (see docs/flx4-controls.md); PAD FX note numbers are inferred.
import { dispatch, type ControlEvent } from './control-event';
import type { ControlId, DeckId } from './registry';
import { getState, update, toast } from '../state/shmeejay-state';
import { getEngine } from '../audio/engine';
import { KEEP_ALIVE, LedSender, ledMessages } from './midi-out';

/** Jog ticks per revolution. */
const JOG_TICKS_PER_REV = 720;

/** Deck notes on status 0x90 (deck 1) / 0x91 (deck 2). Several SHIFT combos send their own note. */
const DECK_NOTES: Record<number, string> = {
  0x3f: 'shift',
  0x0b: 'play', 0x0e: 'play',
  0x0c: 'cue', 0x48: 'cue',
  0x58: 'sync', 0x60: 'sync',
  0x10: 'loopIn', 0x4c: 'loopIn',
  0x11: 'loopOut', 0x4e: 'loopOut',
  0x4d: 'reloopExit', 0x50: 'reloopExit',
  0x51: 'loopCallLeft', 0x3e: 'loopCallLeft',
  0x53: 'loopCallRight', 0x3d: 'loopCallRight',
  0x1b: 'mode.hotCue', 0x69: 'mode.hotCue',
  0x1e: 'mode.padFx1', 0x6b: 'mode.padFx1',
  0x20: 'mode.beatJump', 0x6d: 'mode.beatJump',
  0x22: 'mode.sampler', 0x6f: 'mode.sampler',
};

/** 14-bit CCs on 0xB0/0xB1: MSB number -> control name. LSB is MSB + 0x20. */
const DECK_CCS: Record<number, { id: (d: DeckId) => ControlId; invert?: boolean }> = {
  0x00: { id: (d) => `deck${d}.tempo` },
  0x04: { id: (d) => `ch${d}.trim` },
  0x07: { id: (d) => `ch${d}.hi` },
  0x0b: { id: (d) => `ch${d}.mid` },
  0x0f: { id: (d) => `ch${d}.low` },
  0x13: { id: (d) => `ch${d}.fader` },
};

const GLOBAL_CCS: Record<number, ControlId> = {
  0x1f: 'mixer.crossfader',
  0x17: 'ch1.cfx',
  0x18: 'ch2.cfx',
  0x0c: 'mixer.hpMix',
};

const msb = new Map<string, number>();

function emit(e: ControlEvent) {
  dispatch(e);
}

function button(id: ControlId, on: boolean) {
  emit({ id, type: on ? 'press' : 'release', source: 'midi' });
}

export function handleMidi(data: Uint8Array): void {
  const [status, a, b = 0] = data;
  const type = status & 0xf0;
  const ch = status & 0x0f;
  const on = type === 0x90 && b > 0;

  if (type === 0x90 || type === 0x80) {
    // Deck buttons
    if (ch === 0 || ch === 1) {
      const d = (ch + 1) as DeckId;
      if (a === 0x5c) {
        // SYNC held: the controller reports a long press itself.
        if (on) emit({ id: `deck${d}.sync`, type: 'press', source: 'midi' });
        return;
      }
      if (a === 0x36 || a === 0x67) {
        emit({ id: `deck${d}.jog`, type: on ? 'touch' : 'untouch', source: 'midi' });
        return;
      }
      if (a === 0x54 || a === 0x68) {
        if (on) emit({ id: `ch${d}.cue`, type: 'press', source: 'midi' });
        return;
      }
      const name = DECK_NOTES[a];
      if (name) {
        button(`deck${d}.${name}` as ControlId, on);
      }
      return;
    }
    // Beat FX
    if (ch === 4 || ch === 5) {
      if (a === 0x10 || a === 0x11) {
        const pos = on ? (a === 0x10 ? 0 : 0.5) : 1;
        if (on || currentFxChannel() === (a === 0x10 ? '1' : '2')) emit({ id: 'fx.chSelect', type: 'value', value: pos, source: 'midi' });
        return;
      }
      const map: Record<number, ControlId> = { 0x63: 'fx.select', 0x64: 'fx.select', 0x4a: 'fx.beatLeft', 0x4b: 'fx.beatRight', 0x47: 'fx.onOff', 0x43: 'fx.onOff' };
      if (map[a]) button(map[a], on);
      return;
    }
    // Browser
    if (ch === 6) {
      const map: Record<number, ControlId> = { 0x41: 'browse', 0x42: 'browse', 0x46: 'deck1.load', 0x47: 'deck2.load' };
      if (map[a]) button(map[a], on);
      return;
    }
    // Pads: 0x97/0x98 deck 1 (normal/SHIFT), 0x99/0x9A deck 2.
    if (ch >= 7 && ch <= 10) {
      const d: DeckId = ch <= 8 ? 1 : 2;
      if ((a & 0x0f) > 7) return;
      const pad = (a & 0x07) + 1;
      button(`deck${d}.pad${pad as 1}`, on);
      return;
    }
    return;
  }

  if (type === 0xb0) {
    if (ch === 0 || ch === 1) {
      const d = (ch + 1) as DeckId;
      if (a >= 0x21 && a <= 0x23 || a === 0x29) {
        const ticks = b - 64;
        emit({ id: `deck${d}.jog`, type: 'delta', value: ticks / JOG_TICKS_PER_REV, zone: a === 0x21 ? 'side' : 'top', source: 'midi' });
        return;
      }
      fourteenBit(status, a, b, (n) => DECK_CCS[n]?.id(d));
      return;
    }
    if (ch === 4 && a === 0x02) {
      emit({ id: 'fx.levelDepth', type: 'value', value: b / 127, source: 'midi' });
      return;
    }
    if (ch === 6) {
      if (a === 0x40 || a === 0x64) {
        const detents = b > 64 ? b - 128 : b;
        emit({ id: 'browse', type: 'delta', value: detents, source: 'midi' });
        return;
      }
      fourteenBit(status, a, b, (n) => GLOBAL_CCS[n]);
    }
  }
}

function currentFxChannel() {
  return getState().beatFx.channel;
}

function fourteenBit(status: number, cc: number, value: number, idFor: (msbNumber: number) => ControlId | undefined) {
  if (cc < 0x20) {
    msb.set(`${status}:${cc}`, value);
    return;
  }
  const base = cc - 0x20;
  const id = idFor(base);
  if (!id) return;
  const hi = msb.get(`${status}:${base}`) ?? 0;
  let v = ((hi << 7) | value) / 16383;
  if (id.endsWith('.tempo')) v = 1 - v; // TODO verify direction on hardware
  emit({ id, type: 'value', value: v, source: 'midi' });
}

let ledTimer = 0;
let keepAliveTimer = 0;

/** Channel level 0..1 for the controller's meters, with a short decay. */
const levels: Record<DeckId, number> = { 1: 0, 2: 0 };
const meterBufs: Partial<Record<DeckId, Float32Array<ArrayBuffer>>> = {};
function readLevels() {
  const engine = getEngine();
  for (const d of [1, 2] as const) {
    const a = engine?.channels[d].meter;
    if (!a) continue;
    const buf = (meterBufs[d] ??= new Float32Array(a.fftSize));
    a.getFloatTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
    const target = Math.max(0, Math.min(1, ((peak > 0 ? 20 * Math.log10(peak) : -100) + 42) / 42));
    levels[d] = target > levels[d] ? target : levels[d] * 0.8;
  }
}

function startFeedback(output: MIDIOutput, sysex: boolean) {
  window.clearInterval(ledTimer);
  window.clearInterval(keepAliveTimer);
  const leds = new LedSender((m) => output.send(m));
  // "Track loaded" ring animation on both jogs, like rekordbox on connect.
  output.send([0x9f, 0x00, 0x7f]);
  output.send([0x9f, 0x01, 0x7f]);
  ledTimer = window.setInterval(() => {
    readLevels();
    leds.update(ledMessages(getState(), levels));
  }, 50);
  if (sysex) {
    output.send(KEEP_ALIVE);
    keepAliveTimer = window.setInterval(() => output.send(KEEP_ALIVE), 200);
  }
}

function stopFeedback() {
  window.clearInterval(ledTimer);
  window.clearInterval(keepAliveTimer);
}

export async function connectMidi(): Promise<void> {
  if (!navigator.requestMIDIAccess) {
    update((s) => void (s.ui.midi = { status: 'unsupported' }));
    toast('This browser has no Web MIDI. Use Chrome or Edge for the FLX4.');
    return;
  }
  update((s) => void (s.ui.midi = { status: 'searching' }));
  let access: MIDIAccess;
  // SysEx lets ShmeeJay send the keep-alive the FLX4 expects from DJ software; plain MIDI still works without it.
  let sysex = true;
  try {
    access = await navigator.requestMIDIAccess({ sysex: true });
  } catch {
    sysex = false;
    try {
      access = await navigator.requestMIDIAccess();
    } catch {
      update((s) => void (s.ui.midi = { status: 'denied' }));
      return;
    }
  }
  let currentOutput: MIDIOutput | null = null;
  const attach = () => {
    let found: MIDIInput | null = null;
    access.inputs.forEach((input) => {
      if (/FLX4/i.test(input.name ?? '')) found = input;
    });
    access.inputs.forEach((input) => {
      input.onmidimessage = input === found ? (e) => e.data && handleMidi(e.data) : null;
    });
    let output: MIDIOutput | null = null;
    access.outputs.forEach((o) => {
      if (/FLX4/i.test(o.name ?? '')) output = o;
    });
    if (output !== currentOutput) {
      currentOutput = output;
      if (output) startFeedback(output, sysex);
      else stopFeedback();
    }
    const name = (found as MIDIInput | null)?.name ?? undefined;
    update((s) => void (s.ui.midi = found ? { status: 'connected', name } : { status: 'searching' }));
  };
  access.onstatechange = attach;
  attach();
}
