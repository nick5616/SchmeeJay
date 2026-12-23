// The ShmeeJay store: deck, mixer, Beat FX, library, and UI state.
// Playback position is not here: the audio engine owns time, and the UI reads
// it from the deck clock every frame (see audio/engine.ts).
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { subscribeWithSelector } from 'zustand/middleware';
import type { DeckId } from '../controls/registry';
import type { TempoRange } from '../audio/beats';
import type { Track, TrackAnalysis, LinkedFolder } from '../library/types';
import type { BeatFxKind } from '../audio/beat-fx';
import type { RoomSettings } from '../room/api';
import type { SongRequest, SyncCue } from '../room/protocol';
import { defaultScene, type VisualScene } from '../visuals/scene';

export type PadMode = 'hotCue' | 'keyboard' | 'padFx1' | 'padFx2' | 'beatJump' | 'beatLoop' | 'sampler' | 'keyShift';

export interface LoopState {
  active: boolean;
  inSec: number | null;
  outSec: number | null;
}

export interface DeckState {
  trackId: string | null;
  status: 'empty' | 'loading' | 'ready' | 'error';
  error?: string;
  /** Transport play state. */
  playing: boolean;
  tempoSlider: number;
  tempoRange: TempoRange;
  sync: boolean;
  /** Speed multiplier set by BEAT SYNC; used instead of the slider while sync is on. */
  syncTempo: number;
  isMaster: boolean;
  /** Key lock: tempo changes keep the original key. */
  masterTempo: boolean;
  keyShift: number;
  quantize: boolean;
  vinyl: boolean;
  padMode: PadMode;
  beatJumpScale: number;
  cuePointSec: number;
  loop: LoopState;
  loopAdjust: 'in' | 'out' | null;
  shift: boolean;
  heldPads: number[];
  /** Pad (0-7) or 'cue' held for a paused preview. */
  previewSource: number | 'cue' | null;
}

export interface ChannelState {
  trim: number;
  hi: number;
  mid: number;
  low: number;
  cfx: number;
  cue: boolean;
  fader: number;
}

export type LiveId = 1 | 2;
/** Where a live input goes on the crossfader. */
export type XfAssign = 'A' | 'THRU' | 'B';

export type LiveSource =
  | { kind: 'none' }
  /** An audio input device: a virtual cable (BlackHole, VB-CABLE), an interface, a mic. */
  | { kind: 'device'; deviceId: string; label: string }
  /** A window, tab, or screen shared with its audio. */
  | { kind: 'capture'; label: string; surface: string };

/** A live input strip: anything that isn't a file on a deck. */
export interface LiveInputState {
  source: LiveSource;
  status: 'off' | 'starting' | 'on' | 'error';
  error?: string;
  trim: number;
  hi: number;
  mid: number;
  low: number;
  filter: number;
  fader: number;
  cue: boolean;
  assign: XfAssign;
  /** What's playing on this input ("Artist - Title"), typed by the DJ: now playing and lyrics. */
  title: string;
}

export interface MixerState {
  ch: Record<DeckId, ChannelState>;
  live: Record<LiveId, LiveInputState>;
  /** Talk: duck the music and put the mic on the master. */
  talk: boolean;
  crossfader: number;
  masterLevel: number;
  hpMix: number;
  /** MASTER CUE: the master joins the cue side of the headphones. */
  masterCue: boolean;
  hpLevel: number;
  micLevel: number;
  smartCfx: boolean;
  smartFader: boolean;
  splitCue: boolean;
}

export type FxChannel = '1' | '2' | 'master';

export interface BeatFxState {
  kind: BeatFxKind;
  beatIndex: number;
  channel: FxChannel;
  levelDepth: number;
  on: boolean;
}

export interface LibraryState {
  tracks: Record<string, Track>;
  folders: LinkedFolder[];
  selected: number;
  open: boolean;
  query: string;
  importing: { done: number; total: number } | null;
  /** Bumped whenever track list contents change, for memoized views. */
  revision: number;
}

export interface MeterReading {
  momentary: number;
  shortTerm: number;
  /** 4x-oversampled true peak of the master, dBTP. */
  peakDb: number;
  /** Gain reduction of the master limiter, dB. */
  reductionDb: number;
}

export interface UiState {
  audioReady: boolean;
  learn: boolean;
  hovered: string | null;
  jogLook: 'turntable' | 'flx4';
  waveZoom: number;
  settingsOpen: boolean;
  toast: { text: string; at: number } | null;
  meter: MeterReading;
  midi: { status: 'off' | 'unsupported' | 'searching' | 'connected' | 'denied'; name?: string };
  speakerDeviceId: string;
  headphoneDeviceId: string;
}

export interface RoomParticipant {
  identity: string;
  name: string;
  roles: string[];
}

export interface FloatingReaction {
  id: number;
  emoji: string;
  from: string;
  at: number;
}

/** The DJ's room: link, ON AIR, and who's there. */
export interface RoomState {
  status: 'none' | 'connecting' | 'open' | 'error';
  error?: string;
  slug?: string;
  name?: string;
  inviteToken?: string;
  settings?: RoomSettings;
  /** Room session is live and the master is being published. */
  onAir: boolean;
  busy: boolean;
  sessionId?: string;
  participants: RoomParticipant[];
  reactions: FloatingReaction[];
  panelOpen: boolean;
  djName: string;
  clock: { synced: boolean; rttMs: number };
  /** The sync-lane video playing in the room, if any (the speakers mute for it). */
  sync: SyncCue | null;
  /** Song requests: this session's, plus the ones saved for later. */
  requests: SongRequest[];
  requestsOpen: boolean;
  requestSort: 'votes' | 'time';
}

/** The room scene (the DJ owns it) and the Visuals panel. */
export interface VisualsState {
  scene: VisualScene;
  panelOpen: boolean;
  projectorOpen: boolean;
  /** Flash limiter on this computer's screens (preview and projector). */
  flashLimiter: boolean;
}

export type LyricSlotId = 'deck1' | 'deck2' | 'live1' | 'live2' | 'video';
export const LYRIC_SLOTS: LyricSlotId[] = ['deck1', 'deck2', 'live1', 'live2', 'video'];

/** Lyrics for one source: a deck's track, a live input's typed title, or the sync-lane video. */
export interface LyricSlot {
  /** What they're for: a track id, the typed title, or the video. Empty: nothing there. */
  key: string;
  status: 'none' | 'loading' | 'synced' | 'plain' | 'missing' | 'noroom' | 'error';
  source?: 'own' | 'lrclib';
  docId?: string;
  title?: string;
  artist?: string;
  /** Added to the source's position; saved per track and per video. */
  offsetMs: number;
  error?: string;
  /** Live inputs: the AudioContext time (as heard) the song started, once the DJ sets it. */
  startedAt?: number | null;
}

export interface LyricsState {
  slots: Record<LyricSlotId, LyricSlot>;
  panelOpen: boolean;
  /** The source the panel lists lines for (null: the loudest). */
  focus: LyricSlotId | null;
}

export interface ShmeeJayState {
  room: RoomState;
  visuals: VisualsState;
  lyrics: LyricsState;
  decks: Record<DeckId, DeckState>;
  mixer: MixerState;
  beatFx: BeatFxState;
  library: LibraryState;
  analysis: Record<string, TrackAnalysis | 'pending' | 'failed'>;
  ui: UiState;
}

export function initialDeck(): DeckState {
  return {
    trackId: null,
    status: 'empty',
    playing: false,
    tempoSlider: 0,
    tempoRange: 0.1,
    sync: false,
    syncTempo: 1,
    isMaster: false,
    masterTempo: false,
    keyShift: 0,
    quantize: true,
    vinyl: true,
    padMode: 'hotCue',
    beatJumpScale: 1,
    cuePointSec: 0,
    loop: { active: false, inSec: null, outSec: null },
    loopAdjust: null,
    shift: false,
    heldPads: [],
    previewSource: null,
  };
}

function initialChannel(): ChannelState {
  return { trim: 0.5, hi: 0.5, mid: 0.5, low: 0.5, cfx: 0.5, cue: false, fader: 1 };
}

export function initialLive(): LiveInputState {
  return {
    source: { kind: 'none' },
    status: 'off',
    trim: 0.5,
    hi: 0.5,
    mid: 0.5,
    low: 0.5,
    filter: 0.5,
    fader: 0.8,
    cue: false,
    assign: 'THRU',
    title: '',
  };
}

export function initialState(): ShmeeJayState {
  return {
    room: {
      status: 'none',
      onAir: false,
      busy: false,
      participants: [],
      reactions: [],
      panelOpen: false,
      djName: 'DJ',
      clock: { synced: false, rttMs: 0 },
      sync: null,
      requests: [],
      requestsOpen: false,
      requestSort: 'votes',
    },
    visuals: { scene: defaultScene('dj'), panelOpen: false, projectorOpen: false, flashLimiter: true },
    lyrics: {
      slots: Object.fromEntries(LYRIC_SLOTS.map((id) => [id, { key: '', status: 'none', offsetMs: 0 }])) as Record<LyricSlotId, LyricSlot>,
      panelOpen: false,
      focus: null,
    },
    decks: { 1: initialDeck(), 2: initialDeck() },
    mixer: {
      ch: { 1: initialChannel(), 2: initialChannel() },
      live: { 1: initialLive(), 2: initialLive() },
      talk: false,
      crossfader: 0.5,
      masterLevel: 0.75,
      hpMix: 0,
      masterCue: false,
      hpLevel: 0.7,
      micLevel: 0,
      smartCfx: false,
      smartFader: false,
      splitCue: false,
    },
    beatFx: { kind: 'echo', beatIndex: 3, channel: 'master', levelDepth: 0.5, on: false },
    library: { tracks: {}, folders: [], selected: 0, open: false, query: '', importing: null, revision: 0 },
    analysis: {},
    ui: {
      audioReady: false,
      learn: false,
      hovered: null,
      jogLook: 'turntable',
      waveZoom: 1,
      settingsOpen: false,
      toast: null,
      meter: { momentary: -Infinity, shortTerm: -Infinity, peakDb: -Infinity, reductionDb: 0 },
      midi: { status: 'off' },
      speakerDeviceId: '',
      headphoneDeviceId: '',
    },
  };
}

export const useStore = create<ShmeeJayState>()(subscribeWithSelector(immer(() => initialState())));

export const getState = useStore.getState;
export const setState = useStore.setState;

/** Immer-style update helper: `update(s => { s.decks[1].playing = true })`. */
export function update(fn: (s: ShmeeJayState) => void): void {
  useStore.setState(fn);
}

export function toast(text: string): void {
  update((s) => {
    s.ui.toast = { text, at: Date.now() };
  });
}

/** The track loaded on a deck, if any. */
export function deckTrack(s: ShmeeJayState, deck: DeckId): Track | null {
  const id = s.decks[deck].trackId;
  return id ? (s.library.tracks[id] ?? null) : null;
}

export function deckAnalysis(s: ShmeeJayState, deck: DeckId): TrackAnalysis | null {
  const id = s.decks[deck].trackId;
  const a = id ? s.analysis[id] : undefined;
  return a && typeof a === 'object' ? a : null;
}

/** Library tracks matching the search, in display order. */
export function visibleTracks(lib: LibraryState): Track[] {
  const q = lib.query.trim().toLowerCase();
  const all = Object.values(lib.tracks);
  const filtered = q
    ? all.filter((t) => `${t.title} ${t.artist} ${t.album ?? ''}`.toLowerCase().includes(q))
    : all;
  return filtered.sort((a, b) => b.addedAt - a.addedAt || a.title.localeCompare(b.title));
}
