// Read a control's current value or lit state from the store, by control id.
import type { ControlId, DeckId } from '../controls/registry';
import type { ShmeeJayState } from '../state/shmeejay-state';
import { PRESETS } from '../visuals/scene';

export function controlValue(s: ShmeeJayState, id: ControlId): number {
  const live = /^live([12])\.(.+)$/.exec(id);
  if (live) {
    const l = s.mixer.live[Number(live[1]) as 1 | 2];
    if (live[2] === 'assign') return l.assign === 'A' ? 0 : l.assign === 'THRU' ? 0.5 : 1;
    if (live[2] === 'cue') return 0;
    return l[live[2] as 'trim' | 'hi' | 'mid' | 'low' | 'filter' | 'fader'];
  }
  const m = /^(deck|ch)([12])\.(.+)$/.exec(id);
  if (m) {
    const d = Number(m[2]) as DeckId;
    if (m[1] === 'deck' && m[3] === 'tempo') return (s.decks[d].tempoSlider + 1) / 2;
    if (m[1] === 'ch') {
      const k = m[3] as 'trim' | 'hi' | 'mid' | 'low' | 'cfx' | 'fader';
      return s.mixer.ch[d][k] as number;
    }
    return 0;
  }
  switch (id) {
    case 'mixer.crossfader': return s.mixer.crossfader;
    case 'mixer.masterLevel': return s.mixer.masterLevel;
    case 'mixer.hpMix': return s.mixer.hpMix;
    case 'mixer.hpLevel': return s.mixer.hpLevel;
    case 'mixer.micLevel': return s.mixer.micLevel;
    case 'fx.levelDepth': return s.beatFx.levelDepth;
    case 'visuals.intensity': return s.visuals.scene.intensity;
    case 'fx.chSelect': return s.beatFx.channel === '1' ? 0 : s.beatFx.channel === '2' ? 0.5 : 1;
    default: return 0;
  }
}

const MODE_PAIRS: Record<string, [string, string]> = {
  hotCue: ['hotCue', 'keyboard'],
  padFx1: ['padFx1', 'padFx2'],
  beatJump: ['beatJump', 'beatLoop'],
  sampler: ['sampler', 'keyShift'],
};

export function controlLit(s: ShmeeJayState, id: ControlId): boolean {
  if (id === 'live1.cue' || id === 'live2.cue') return s.mixer.live[id === 'live1.cue' ? 1 : 2].cue;
  if (id === 'room.talk') return s.mixer.talk;
  if (id.startsWith('visuals.')) {
    const v = s.visuals.scene;
    const preset = /^visuals\.preset(\d)$/.exec(id);
    if (preset) return PRESETS[Number(preset[1]) - 1]?.name === v.name;
    if (id === 'visuals.blackout') return v.blackout;
    if (id === 'visuals.auto') return v.auto;
    return false;
  }
  const m = /^(deck|ch)([12])\.(.+)$/.exec(id);
  if (m) {
    const d = Number(m[2]) as DeckId;
    const deck = s.decks[d];
    if (m[1] === 'ch') return m[3] === 'cue' && s.mixer.ch[d].cue;
    const name = m[3];
    if (name.startsWith('mode.')) return MODE_PAIRS[name.slice(5)].includes(deck.padMode);
    switch (name) {
      case 'play': return deck.playing;
      case 'cue': return deck.status === 'ready' && (!deck.playing || deck.previewSource === 'cue');
      case 'sync': return deck.sync;
      case 'shift': return deck.shift;
      case 'loopIn': return deck.loop.active || deck.loopAdjust === 'in';
      case 'loopOut': return deck.loop.active || deck.loopAdjust === 'out';
      case 'reloopExit': return deck.loop.active;
      default: return false;
    }
  }
  switch (id) {
    case 'mixer.masterCue': return s.mixer.masterCue;
    case 'mixer.smartCfx': return s.mixer.smartCfx;
    case 'mixer.smartFader': return s.mixer.smartFader;
    case 'fx.onOff': return s.beatFx.on;
    case 'browse': return s.library.open;
    default: return false;
  }
}
