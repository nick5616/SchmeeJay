// Maps every ControlEvent to what it does. The one place control behavior lives,
// so mouse, keyboard, MIDI, and remote co-DJs all behave the same.
import { setControlHandler, type ControlEvent } from './control-event';
import type { ControlId, DeckId } from './registry';
import * as deck from './deck-actions';
import { getState, update, visibleTracks, toast } from '../state/shmeejay-state';
import { getEngine } from '../audio/engine';
import { BEAT_FX_KINDS, BEAT_VALUES } from '../audio/beat-fx';
import { PRESETS, applyPreset } from '../visuals/scene';
import { changeScene, nextScene } from '../visuals/dj-visuals';

const SYNC_HOLD_MS = 1000;
const DOUBLE_LOAD_MS = 400;
const lastLoad: Record<DeckId, number> = { 1: 0, 2: 0 };
const syncTimers: Partial<Record<DeckId, { timer: number; long: boolean }>> = {};

function shiftHeld(d?: DeckId): boolean {
  const s = getState();
  return d ? s.decks[d].shift : s.decks[1].shift || s.decks[2].shift;
}

function handleDeck(d: DeckId, name: string, e: ControlEvent) {
  const shift = shiftHeld(d);
  const press = e.type === 'press';
  const release = e.type === 'release';

  if (name.startsWith('pad')) {
    const i = Number(name.slice(3)) - 1;
    if (press) deck.padPress(d, i, shift);
    if (release) deck.padRelease(d, i);
    return;
  }
  if (name.startsWith('mode.')) {
    if (press) deck.setPadMode(d, name.slice(5) as 'hotCue' | 'padFx1' | 'beatJump' | 'sampler', shift);
    return;
  }

  switch (name) {
    case 'shift':
      if (press || release) update((s) => void (s.decks[d].shift = press));
      return;
    case 'play':
      if (press) deck.playPress(d, shift);
      return;
    case 'cue':
      if (press) deck.cuePress(d, shift);
      if (release) deck.cueRelease(d);
      return;
    case 'sync':
      if (press && shift) {
        deck.cycleTempoRange(d);
        return;
      }
      if (press) {
        const entry = { long: false, timer: 0 };
        entry.timer = window.setTimeout(() => {
          entry.long = true;
          deck.setMaster(d);
        }, SYNC_HOLD_MS);
        syncTimers[d] = entry;
      }
      if (release) {
        const entry = syncTimers[d];
        if (!entry) return;
        window.clearTimeout(entry.timer);
        syncTimers[d] = undefined;
        if (!entry.long) deck.toggleSync(d);
      }
      return;
    case 'tempo':
      if (e.type === 'value') deck.setTempoSlider(d, e.value * 2 - 1);
      return;
    case 'jog':
      if (e.type === 'touch') deck.setScratching(d, true);
      if (e.type === 'untouch') deck.setScratching(d, false);
      if (e.type === 'delta') deck.jogTurn(d, e.value, e.zone ?? 'side', shift);
      return;
    case 'loopIn':
      if (press) deck.loopInPress(d, shift);
      if (release) deck.loopInRelease(d);
      return;
    case 'loopOut':
      if (press) deck.loopOutPress(d, shift);
      return;
    case 'reloopExit':
      if (press) deck.reloopExit(d, shift);
      return;
    case 'loopCallLeft':
      if (press) deck.loopCall(d, -1, shift);
      return;
    case 'loopCallRight':
      if (press) deck.loopCall(d, 1, shift);
      return;
    case 'load':
      if (!press) return;
      // Pressed twice quickly: instant doubles.
      if (performance.now() - lastLoad[d] < DOUBLE_LOAD_MS) {
        lastLoad[d] = 0;
        void deck.instantDouble(d);
        update((s) => void (s.library.open = false));
        return;
      }
      lastLoad[d] = performance.now();
      loadSelected(d);
      return;
  }
}

function loadSelected(d: DeckId) {
  const lib = getState().library;
  const track = visibleTracks(lib)[lib.selected];
  if (!track) {
    toast('Pick a track in the library first.');
    return;
  }
  void deck.loadTrack(d, track.id);
  update((s) => void (s.library.open = false));
}

function handleChannel(d: DeckId, name: string, e: ControlEvent) {
  if (name === 'cue') {
    if (e.type !== 'press') return;
    if (shiftHeld(d)) deck.tapBeat(d);
    else update((s) => void (s.mixer.ch[d].cue = !s.mixer.ch[d].cue));
    return;
  }
  if (e.type !== 'value') return;
  const key = name as 'trim' | 'hi' | 'mid' | 'low' | 'cfx' | 'fader';
  update((s) => void (s.mixer.ch[d][key] = clamp01(e.value)));
}

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

function handleGlobal(id: ControlId, e: ControlEvent) {
  const shift = shiftHeld();
  const press = e.type === 'press';
  const value = e.type === 'value' ? clamp01(e.value) : null;
  switch (id) {
    case 'mixer.crossfader':
      if (value !== null) update((s) => void (s.mixer.crossfader = value));
      return;
    case 'mixer.masterLevel':
      if (value !== null) update((s) => void (s.mixer.masterLevel = value));
      return;
    case 'mixer.hpMix':
      if (value !== null) update((s) => void (s.mixer.hpMix = value));
      return;
    case 'mixer.hpLevel':
      if (value !== null) update((s) => void (s.mixer.hpLevel = value));
      return;
    case 'mixer.micLevel':
      if (value !== null) {
        update((s) => void (s.mixer.micLevel = value));
        if (value > 0) getEngine()?.enableMic().catch(() => toast('Microphone permission was denied.'));
      }
      return;
    case 'mixer.masterCue':
      if (press) update((s) => void (s.mixer.masterCue = !s.mixer.masterCue));
      return;
    case 'mixer.smartCfx':
      if (press) update((s) => void (s.mixer.smartCfx = !s.mixer.smartCfx));
      return;
    case 'mixer.smartFader':
      if (press) update((s) => void (s.mixer.smartFader = !s.mixer.smartFader));
      return;
    case 'browse':
      if (press) update((s) => void (s.library.open = !s.library.open));
      if (e.type === 'delta') {
        if (shift) {
          update((s) => void (s.ui.waveZoom = Math.max(0.25, Math.min(4, s.ui.waveZoom * (e.value > 0 ? 1.25 : 0.8)))));
          return;
        }
        update((s) => {
          if (!s.library.open) {
            s.library.open = true;
            return;
          }
          const count = visibleTracks(s.library).length;
          s.library.selected = Math.max(0, Math.min(count - 1, s.library.selected + Math.round(e.value)));
        });
      }
      return;
    case 'fx.beatLeft':
      if (press) update((s) => void (s.beatFx.beatIndex = Math.max(0, s.beatFx.beatIndex - 1)));
      return;
    case 'fx.beatRight':
      if (press) update((s) => void (s.beatFx.beatIndex = Math.min(BEAT_VALUES.length - 1, s.beatFx.beatIndex + 1)));
      return;
    case 'fx.select':
      if (press) {
        update((s) => {
          const i = BEAT_FX_KINDS.indexOf(s.beatFx.kind);
          const n = BEAT_FX_KINDS.length;
          s.beatFx.kind = BEAT_FX_KINDS[(i + (shift ? n - 1 : 1)) % n];
        });
      }
      return;
    case 'fx.chSelect':
      if (value !== null) update((s) => void (s.beatFx.channel = value < 0.25 ? '1' : value < 0.75 ? '2' : 'master'));
      return;
    case 'fx.levelDepth':
      if (value !== null) update((s) => void (s.beatFx.levelDepth = value));
      return;
    case 'fx.onOff':
      if (press) update((s) => void (s.beatFx.on = shift ? false : !s.beatFx.on));
      return;
  }
}

function handleLive(n: 1 | 2, name: string, e: ControlEvent) {
  if (name === 'cue') {
    if (e.type === 'press') update((s) => void (s.mixer.live[n].cue = !s.mixer.live[n].cue));
    return;
  }
  if (e.type !== 'value') return;
  const v = clamp01(e.value);
  if (name === 'assign') {
    update((s) => void (s.mixer.live[n].assign = v < 0.25 ? 'A' : v < 0.75 ? 'THRU' : 'B'));
    return;
  }
  const key = name as 'trim' | 'hi' | 'mid' | 'low' | 'filter' | 'fader';
  update((s) => void (s.mixer.live[n][key] = v));
}

function toggleTalk() {
  const on = !getState().mixer.talk;
  update((s) => void (s.mixer.talk = on));
  if (on) {
    getEngine()
      ?.enableMic()
      .catch(() => {
        update((s) => void (s.mixer.talk = false));
        toast('Microphone permission was denied.');
      });
  }
}

function handleVisuals(e: ControlEvent) {
  if (e.id === 'visuals.intensity') {
    if (e.type === 'value') changeScene((s) => ({ ...s, intensity: clamp01(e.value) }));
    return;
  }
  if (e.type !== 'press') return;
  const preset = /^visuals\.preset(\d)$/.exec(e.id);
  if (preset) {
    const name = PRESETS[Number(preset[1]) - 1]?.name;
    if (name) changeScene((s) => applyPreset(s, name));
    return;
  }
  switch (e.id) {
    case 'visuals.next':
      nextScene();
      break;
    case 'visuals.blackout':
      changeScene((s) => ({ ...s, blackout: !s.blackout }));
      break;
    case 'visuals.auto':
      changeScene((s) => ({ ...s, auto: !s.auto }));
      break;
  }
}

export function handleControl(e: ControlEvent): void {
  const live = /^live([12])\.(.+)$/.exec(e.id);
  if (live) {
    handleLive(Number(live[1]) as 1 | 2, live[2], e);
    return;
  }
  if (e.id === 'room.talk') {
    if (e.type === 'press') toggleTalk();
    return;
  }
  if (e.id.startsWith('visuals.')) {
    handleVisuals(e);
    return;
  }
  const m = /^(deck|ch)([12])\.(.+)$/.exec(e.id);
  if (m) {
    const d = Number(m[2]) as DeckId;
    if (m[1] === 'deck') handleDeck(d, m[3], e);
    else handleChannel(d, m[3], e);
    return;
  }
  handleGlobal(e.id, e);
}

export function installHandlers(): void {
  setControlHandler(handleControl);
}
