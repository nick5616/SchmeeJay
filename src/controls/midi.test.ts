import { afterEach, describe, expect, it } from 'vitest';
import { handleMidi } from './midi';
import { onControlEvent, type ControlEvent } from './control-event';

let events: ControlEvent[] = [];
const stop = onControlEvent((e) => events.push(e));
afterEach(() => {
  events = [];
});

const midi = (...bytes: number[]) => handleMidi(Uint8Array.from(bytes));

describe('FLX4 MIDI', () => {
  it('maps deck buttons per channel', () => {
    midi(0x90, 0x0b, 0x7f);
    midi(0x91, 0x0c, 0x00);
    expect(events).toMatchObject([
      { id: 'deck1.play', type: 'press' },
      { id: 'deck2.cue', type: 'release' },
    ]);
  });

  it('combines 14-bit channel faders', () => {
    midi(0xb1, 0x13, 0x40);
    midi(0xb1, 0x33, 0x00);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'ch2.fader', type: 'value' });
    expect((events[0] as { value: number }).value).toBeCloseTo(0.5, 2);
  });

  it('turns jog ticks into revolutions with the touched zone', () => {
    midi(0xb0, 0x22, 64 + 72);
    midi(0xb0, 0x21, 64 - 36);
    expect(events).toMatchObject([
      { id: 'deck1.jog', type: 'delta', value: 0.1, zone: 'top' },
      { id: 'deck1.jog', type: 'delta', value: -0.05, zone: 'side' },
    ]);
  });

  it('maps pads in every mode to a pad index', () => {
    midi(0x97, 0x00, 0x7f); // hot cue pad 1, deck 1
    midi(0x9a, 0x27, 0x7f); // shifted beat jump pad 8, deck 2
    midi(0x99, 0x63, 0x7f); // beat loop pad 4, deck 2
    expect(events.map((e) => e.id)).toEqual(['deck1.pad1', 'deck2.pad8', 'deck2.pad4']);
  });

  it('reads the browse encoder as signed detents', () => {
    midi(0xb6, 0x40, 0x01);
    midi(0xb6, 0x40, 0x7f);
    expect(events).toMatchObject([
      { id: 'browse', value: 1 },
      { id: 'browse', value: -1 },
    ]);
  });
});

void stop;
