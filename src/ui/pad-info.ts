// What each pad shows (label, color, lit) for the current pad mode. Shared by
// the on-screen pads and the FLX4's pad LEDs.
import type { DeckId } from '../controls/registry';
import { deckTrack, type ShmeeJayState } from '../state/shmeejay-state';
import { HOT_CUE_COLORS, HOT_CUE_LETTERS } from '../library/types';
import { BEAT_JUMP_PADS, BEAT_LOOP_PADS, KEYBOARD_SEMITONES, KEY_SHIFT_PADS, PAD_FX } from '../controls/deck-actions';
import { SAMPLE_NAMES } from '../audio/sampler';

const MODE_COLORS: Record<string, string> = {
  hotCue: '#ffffff',
  keyboard: '#ff5ca8',
  padFx1: '#b05cff',
  padFx2: '#7a5cff',
  beatJump: '#2da7ff',
  beatLoop: '#f5a623',
  sampler: '#33e0d0',
  keyShift: '#f5c518',
};

function frac(n: number): string {
  if (n >= 1) return `${n}`;
  return `1/${Math.round(1 / n)}`;
}

export function padInfo(s: ShmeeJayState, deck: DeckId, i: number): { label: string; color: string; dim: boolean } {
  const d = s.decks[deck];
  const mode = d.padMode;
  switch (mode) {
    case 'hotCue': {
      const cue = deckTrack(s, deck)?.hotCues[i];
      return { label: HOT_CUE_LETTERS[i], color: cue ? HOT_CUE_COLORS[i] : '#3a3a3a', dim: !cue };
    }
    case 'beatJump': {
      const n = BEAT_JUMP_PADS[i] * d.beatJumpScale;
      return { label: `${n < 0 ? '◀' : '▶'} ${frac(Math.abs(n))}`, color: MODE_COLORS.beatJump, dim: true };
    }
    case 'beatLoop': {
      return { label: frac(BEAT_LOOP_PADS[i]), color: MODE_COLORS.beatLoop, dim: !d.loop.active };
    }
    case 'padFx1':
    case 'padFx2': {
      const fx = PAD_FX[mode][i];
      const label = fx.kind === 'reverse' ? 'REVERSE' : `${fx.kind.toUpperCase()} ${frac(fx.beats)}`;
      return { label, color: MODE_COLORS[mode], dim: true };
    }
    case 'sampler':
      return { label: SAMPLE_NAMES[i], color: MODE_COLORS.sampler, dim: true };
    case 'keyboard': {
      const st = KEYBOARD_SEMITONES[i];
      return { label: st === 0 ? '±0' : `+${st}`, color: MODE_COLORS.keyboard, dim: d.keyShift !== st };
    }
    case 'keyShift': {
      const st = KEY_SHIFT_PADS[i];
      return { label: st === 0 ? '±0' : st > 0 ? `+${st}` : `${st}`, color: MODE_COLORS.keyShift, dim: d.keyShift !== st };
    }
  }
}
