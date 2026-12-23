// The control registry: every control on the DDJ-FLX4 replica, with its printed
// label and what it does. Mouse, keyboard, MIDI, and (later) remote co-DJs all
// address controls by these ids. See docs/flx4-controls.md for sources.

import { PRESETS } from '../visuals/scene';

export type DeckId = 1 | 2;
export type ControlKind = 'button' | 'pad' | 'knob' | 'fader' | 'crossfader' | 'jog' | 'encoder' | 'switch';
export type Section = 'deck' | 'mixer' | 'browser' | 'beatfx' | 'live' | 'room' | 'visuals';

export interface ControlDef {
  id: ControlId;
  /** Text printed on or beside the control. */
  label: string;
  /** Secondary label printed for the SHIFT function, if any. */
  shiftLabel?: string;
  kind: ControlKind;
  section: Section;
  deck?: DeckId;
  /** What it does, shown in learn mode. */
  job: string;
  /** What it does with SHIFT held. */
  shiftJob?: string;
  /** Resting value for knobs and faders, 0..1. */
  defaultValue?: number;
}

const PAD_MODES = ['hotCue', 'padFx1', 'beatJump', 'sampler'] as const;
export type PadModeButton = (typeof PAD_MODES)[number];

type DeckControlName =
  | 'shift' | 'play' | 'cue' | 'sync' | 'tempo' | 'jog'
  | 'loopIn' | 'loopOut' | 'reloopExit' | 'loopCallLeft' | 'loopCallRight'
  | `mode.${PadModeButton}`
  | `pad${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'load';
type ChannelControlName = 'trim' | 'hi' | 'mid' | 'low' | 'cfx' | 'cue' | 'fader';
export type LiveControlName = 'trim' | 'hi' | 'mid' | 'low' | 'filter' | 'fader' | 'cue' | 'assign';

export type ControlId =
  | `deck${DeckId}.${DeckControlName}`
  | `ch${DeckId}.${ChannelControlName}`
  | `live${1 | 2}.${LiveControlName}`
  | 'room.talk'
  | `visuals.preset${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'visuals.next' | 'visuals.blackout' | 'visuals.auto' | 'visuals.intensity'
  | 'mixer.crossfader' | 'mixer.masterLevel' | 'mixer.masterCue' | 'mixer.hpMix' | 'mixer.hpLevel' | 'mixer.micLevel'
  | 'mixer.smartCfx' | 'mixer.smartFader'
  | 'browse'
  | 'fx.beatLeft' | 'fx.beatRight' | 'fx.select' | 'fx.chSelect' | 'fx.levelDepth' | 'fx.onOff';

const defs: ControlDef[] = [];
const add = (d: ControlDef) => defs.push(d);

for (const deck of [1, 2] as const) {
  const p = `deck${deck}` as const;
  add({ id: `${p}.shift`, label: 'SHIFT', kind: 'button', section: 'deck', deck,
    job: 'Hold to use the second function printed under other controls.' });
  add({ id: `${p}.play`, label: 'PLAY/PAUSE ▶/❚❚', kind: 'button', section: 'deck', deck,
    job: 'Start or pause the track.',
    shiftJob: 'Stutter: back to the cue point and keep playing.' });
  add({ id: `${p}.cue`, label: 'CUE', kind: 'button', section: 'deck', deck,
    job: 'Paused: set the cue point here, or hold at the cue point to preview. Playing: return to the cue point and pause.',
    shiftJob: 'Jump to the start of the track.' });
  add({ id: `${p}.sync`, label: 'BEAT SYNC', shiftLabel: 'TEMPO RANGE', kind: 'button', section: 'deck', deck,
    job: 'Match tempo and beat to the master deck. Hold for 1 second to make this deck the master.',
    shiftJob: 'Cycle the tempo slider range: ±6%, ±10%, ±16%, WIDE.' });
  add({ id: `${p}.tempo`, label: 'TEMPO', kind: 'fader', section: 'deck', deck, defaultValue: 0.5,
    job: 'Playback speed. Down is faster. Range is set with SHIFT + BEAT SYNC.' });
  add({ id: `${p}.jog`, label: 'JOG', kind: 'jog', section: 'deck', deck,
    job: 'Top: scratch (vinyl mode) or bend. Side ring: pitch bend to nudge the beat into place. Paused: scrub.',
    shiftJob: 'Fast search through the track.' });
  add({ id: `${p}.loopIn`, label: 'IN', shiftLabel: '4BEAT', kind: 'button', section: 'deck', deck,
    job: 'Set the loop in point. Hold for 1 second to start a 4-beat loop.',
    shiftJob: 'Adjust the loop in point with the jog wheel.' });
  add({ id: `${p}.loopOut`, label: 'OUT', shiftLabel: 'ADJUST', kind: 'button', section: 'deck', deck,
    job: 'Set the loop out point and start looping.',
    shiftJob: 'Adjust the loop out point with the jog wheel.' });
  add({ id: `${p}.reloopExit`, label: 'RELOOP/EXIT', kind: 'button', section: 'deck', deck,
    job: 'Looping: exit the loop. Not looping: jump back into the last loop.',
    shiftJob: 'Jump back to the loop in point and stop.' });
  add({ id: `${p}.loopCallLeft`, label: 'CUE/LOOP CALL ◀', shiftLabel: '1/2X', kind: 'button', section: 'deck', deck,
    job: 'Looping: halve the loop. Otherwise: call the previous memory cue or memory loop.',
    shiftJob: 'Delete the memory cue or loop at the playhead.' });
  add({ id: `${p}.loopCallRight`, label: 'CUE/LOOP CALL ▶', shiftLabel: '2X', kind: 'button', section: 'deck', deck,
    job: 'Looping: double the loop. Otherwise: call the next memory cue or memory loop.',
    shiftJob: 'Save a memory cue here, or the active loop as a memory loop (up to 10 per track).' });
  add({ id: `${p}.mode.hotCue`, label: 'HOT CUE', shiftLabel: 'KEYBOARD', kind: 'button', section: 'deck', deck,
    job: 'Pads set and call hot cues A-H.', shiftJob: 'Keyboard mode: pads play hot cue A at different keys.' });
  add({ id: `${p}.mode.padFx1`, label: 'PAD FX1', shiftLabel: 'PAD FX2', kind: 'button', section: 'deck', deck,
    job: 'Pads trigger rolls, trans, and brake while held.', shiftJob: 'Second bank of pad effects.' });
  add({ id: `${p}.mode.beatJump`, label: 'BEAT JUMP', shiftLabel: 'BEAT LOOP', kind: 'button', section: 'deck', deck,
    job: 'Pads jump back or forward 1, 2, 4, or 8 beats.', shiftJob: 'Beat loop: pads start loops from 1/4 to 32 beats.' });
  add({ id: `${p}.mode.sampler`, label: 'SAMPLER', shiftLabel: 'KEY SHIFT', kind: 'button', section: 'deck', deck,
    job: 'Pads play the 8 sampler slots.', shiftJob: 'Key shift: pads change the key without changing tempo.' });
  for (let i = 1; i <= 8; i++) {
    add({ id: `${p}.pad${i as 1}`, label: `${i}`, kind: 'pad', section: 'deck', deck,
      job: 'Does what the selected pad mode says.', shiftJob: 'Hot cue mode: delete this hot cue. Sampler: stop the slot.' });
  }
  add({ id: `${p}.load`, label: 'LOAD', kind: 'button', section: 'browser', deck,
    job: `Load the selected library track onto deck ${deck}. Press twice quickly: instant doubles (the other deck's track, at the same place and tempo).` });

  const c = `ch${deck}` as const;
  add({ id: `${c}.trim`, label: 'TRIM', kind: 'knob', section: 'mixer', deck, defaultValue: 0.5,
    job: 'Input gain for the channel. Set so the level meter peaks just below the top.' });
  add({ id: `${c}.hi`, label: 'HI', kind: 'knob', section: 'mixer', deck, defaultValue: 0.5, job: 'High EQ, -26 dB to +6 dB.' });
  add({ id: `${c}.mid`, label: 'MID', kind: 'knob', section: 'mixer', deck, defaultValue: 0.5, job: 'Mid EQ, -26 dB to +6 dB.' });
  add({ id: `${c}.low`, label: 'LOW', kind: 'knob', section: 'mixer', deck, defaultValue: 0.5, job: 'Low EQ, -26 dB to +6 dB.' });
  add({ id: `${c}.cfx`, label: 'CFX', kind: 'knob', section: 'mixer', deck, defaultValue: 0.5,
    job: 'Color FX filter. Left: low-pass. Right: high-pass. Center: off. With SMART CFX on, adds a beat echo.' });
  add({ id: `${c}.cue`, label: 'CUE', kind: 'button', section: 'mixer', deck,
    job: 'Send this channel to the headphones.',
    shiftJob: 'Tap on the beat (four or more taps) to set the track’s BPM and beat grid.' });
  add({ id: `${c}.fader`, label: 'CH FADER', kind: 'fader', section: 'mixer', deck, defaultValue: 1,
    job: 'Channel volume.' });
}

add({ id: 'mixer.crossfader', label: 'CROSSFADER', kind: 'crossfader', section: 'mixer', defaultValue: 0.5,
  job: 'Blend between deck 1 (left) and deck 2 (right).' });
add({ id: 'mixer.masterLevel', label: 'MASTER LEVEL', kind: 'knob', section: 'mixer', defaultValue: 0.75,
  job: 'Master output volume. Listeners hear the master after the limiter.' });
add({ id: 'mixer.masterCue', label: 'MASTER CUE', kind: 'button', section: 'mixer',
  job: 'Put the master in the headphones on the cue side, to check what the room hears while you cue.' });
add({ id: 'mixer.hpMix', label: 'HEADPHONES MIX', shiftLabel: 'CUE ◀▶ MASTER', kind: 'knob', section: 'mixer', defaultValue: 0,
  job: 'Headphone balance between the cued channels (left) and the master (right).' });
add({ id: 'mixer.hpLevel', label: 'HEADPHONES LEVEL', kind: 'knob', section: 'mixer', defaultValue: 0.7,
  job: 'Headphone volume.' });
add({ id: 'mixer.micLevel', label: 'MIC LEVEL', kind: 'knob', section: 'mixer', defaultValue: 0,
  job: 'Microphone volume into the master. Turning it up asks for the microphone.' });
add({ id: 'mixer.smartCfx', label: 'SMART CFX', kind: 'button', section: 'mixer',
  job: 'Turns the CFX knobs into filter plus beat echo.' });
add({ id: 'mixer.smartFader', label: 'SMART FADER', kind: 'button', section: 'mixer',
  job: 'Bass swap: as the crossfader moves, the outgoing deck loses its low end.' });
add({ id: 'browse', label: 'BROWSE', kind: 'encoder', section: 'browser',
  job: 'Turn to open the library and move through tracks. Press to toggle the library.',
  shiftJob: 'Turn to zoom the waveforms.' });

add({ id: 'fx.beatLeft', label: 'BEAT ◀', kind: 'button', section: 'beatfx', job: 'Halve the Beat FX timing.' });
add({ id: 'fx.beatRight', label: 'BEAT ▶', kind: 'button', section: 'beatfx', job: 'Double the Beat FX timing.' });
add({ id: 'fx.select', label: 'FX SELECT', kind: 'button', section: 'beatfx',
  job: 'Next Beat FX.', shiftJob: 'Previous Beat FX.' });
add({ id: 'fx.chSelect', label: 'CH SELECT', kind: 'switch', section: 'beatfx',
  job: 'Which channel the Beat FX applies to: 1, 2, or MASTER.' });
add({ id: 'fx.levelDepth', label: 'LEVEL/DEPTH', kind: 'knob', section: 'beatfx', defaultValue: 0.5,
  job: 'How much effect is heard.' });
add({ id: 'fx.onOff', label: 'ON/OFF', kind: 'button', section: 'beatfx',
  job: 'Turn the Beat FX on or off.', shiftJob: 'Turn the Beat FX off.' });

// Live input strips sit beside the replica; they are ShmeeJay's own, not FLX4 controls.
for (const n of [1, 2] as const) {
  const p = `live${n}` as const;
  add({ id: `${p}.trim`, label: 'TRIM', kind: 'knob', section: 'live', defaultValue: 0.5,
    job: `Input gain for live input ${n}.` });
  add({ id: `${p}.hi`, label: 'HI', kind: 'knob', section: 'live', defaultValue: 0.5, job: 'High EQ, -26 dB to +6 dB.' });
  add({ id: `${p}.mid`, label: 'MID', kind: 'knob', section: 'live', defaultValue: 0.5, job: 'Mid EQ, -26 dB to +6 dB.' });
  add({ id: `${p}.low`, label: 'LOW', kind: 'knob', section: 'live', defaultValue: 0.5, job: 'Low EQ, -26 dB to +6 dB.' });
  add({ id: `${p}.filter`, label: 'FILTER', kind: 'knob', section: 'live', defaultValue: 0.5,
    job: 'Left: low-pass. Right: high-pass. Center: off.' });
  add({ id: `${p}.fader`, label: 'FADER', kind: 'fader', section: 'live', defaultValue: 0.8,
    job: `Volume of live input ${n} into the master.` });
  add({ id: `${p}.cue`, label: 'CUE', kind: 'button', section: 'live',
    job: 'Send this input to the headphones. Works best when the app plays to a virtual device, not your speakers.' });
  add({ id: `${p}.assign`, label: 'A · THRU · B', kind: 'switch', section: 'live', defaultValue: 0.5,
    job: 'Crossfader assign: A follows deck 1\'s side, B follows deck 2\'s side, THRU ignores the crossfader.' });
}
add({ id: 'room.talk', label: 'TALK', kind: 'button', section: 'room',
  job: 'Talk over the music: ducks the music by 14 dB and puts the microphone on the master. Press again to stop.' });

PRESETS.slice(0, 8).forEach((p, i) =>
  add({ id: `visuals.preset${(i + 1) as 1}`, label: p.label.toUpperCase(), kind: 'button', section: 'visuals',
    job: `Room visuals: switch to the ${p.label} scene.` }));
add({ id: 'visuals.next', label: 'NEXT SCENE', kind: 'button', section: 'visuals',
  job: 'Room visuals: the next scene in the Auto rotation.' });
add({ id: 'visuals.blackout', label: 'BLACKOUT', kind: 'button', section: 'visuals',
  job: 'Fade the room visuals to black. Press again to bring them back.' });
add({ id: 'visuals.auto', label: 'AUTO', kind: 'button', section: 'visuals',
  job: 'Change scenes on phrase boundaries and track changes.' });
add({ id: 'visuals.intensity', label: 'INTENSITY', kind: 'knob', section: 'visuals', defaultValue: 0.7,
  job: 'How strongly the room visuals react to the music.' });

export const CONTROLS: readonly ControlDef[] = defs;
const byId = new Map(defs.map((d) => [d.id, d]));

export function control(id: ControlId): ControlDef {
  const d = byId.get(id);
  if (!d) throw new Error(`Unknown control ${id}`);
  return d;
}

export function isControlId(id: string): id is ControlId {
  return byId.has(id as ControlId);
}

export function deckControl(deck: DeckId, name: DeckControlName): ControlId {
  return `deck${deck}.${name}` as ControlId;
}

export function channelControl(deck: DeckId, name: ChannelControlName): ControlId {
  return `ch${deck}.${name}` as ControlId;
}

export { PAD_MODES };
