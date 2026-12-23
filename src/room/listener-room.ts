// The listener's side of a room: join with a display name, play the DJ's
// broadcast, and apply the beat feed and now-playing info at the moment the
// matching audio reaches this listener's ears.
import { create } from 'zustand';
import { Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from 'livekit-client';
import { roomApi, type NewRequest, type Resolved, type RoomView } from './api';
import { RoomClock, clockUrl } from './clock';
import {
  decode, encode, extrapolatePhase, fromServer, rolesOf, trusted,
  type BeatFrame, type LibraryHit, type NowPlaying, type Role, type RoomMessage, type SongRequest, type SyncCue,
} from './protocol';
import { SyncLane } from '../sync/lane';
import {
  acceptScene, applyPreset, autoAdvance, canSetForEveryone, defaultScene, effectiveScene, lyricsLook, sanitizeScene,
  type Look, type LyricsLook, type VisualScene,
} from '../visuals/scene';
import { sanitizeDoc, type LyricDoc } from '../lyrics/lrc';
import { sanitizeRefs, shownLyrics, type ShownLyrics } from '../lyrics/pick';
import type { BeatPosition, TrackerOutput } from '../visuals/inputs';
import type { VisualSource } from '../visuals/loop';

/** How deep the listener's jitter buffer aims to be: deeper means fewer dropouts. */
const JITTER_TARGET_MS = 500;
/**
 * Delay the WebRTC stats don't report: Web Audio into the outgoing track, the
 * Opus encoder's look-ahead, decoding, and the received track back into Web
 * Audio. Calibrated in Chrome by lining kick onsets up with the beat feed
 * (npm run e2e:room); the spec's absolute-capture-time measurement would replace it.
 */
const PIPELINE_MS = 34;

export interface Person {
  identity: string;
  name: string;
  dj: boolean;
}

export interface ListenerState {
  phase: 'loading' | 'notfound' | 'join' | 'connecting' | 'in' | 'error';
  error?: string;
  slug: string;
  token: string;
  room?: RoomView;
  name: string;
  onAir: boolean;
  hearing: boolean;
  nowPlaying: NowPlaying | null;
  people: Person[];
  reactions: { id: number; emoji: string; from: string }[];
  /** DJ master to this listener's ears, ms. */
  playoutMs: number;
  clockSynced: boolean;
  clockRttMs: number;
  volume: number;
  identity: string;
  roles: Role[];
  /** The room scene, as of the audio this listener hears now. */
  roomScene: VisualScene;
  /** This listener's own changes (saved per room on this device). */
  look: Look;
  prefs: { flashLimiter: boolean; batterySaver: boolean };
  /** Header and footer hidden, visuals only. */
  immersive: boolean;
  /** Identifies this listener to the request API. */
  guestKey: string;
  /** The room's current requests (decline reasons only on this listener's own). */
  requests: SongRequest[];
  requestsOpen: boolean;
  /** The sync-lane video playing in the room, if any. */
  sync: SyncCue | null;
}

const PREFS = 'shmeejay.visualPrefs';
const lookKey = (slug: string) => `shmeejay.look.${slug}`;

function loadJson<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? 'null') as T) };
  } catch {
    return fallback;
  }
}

/** Phones start in battery saver. */
const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse) and (max-width: 820px)').matches;

export const useListener = create<ListenerState>(() => ({
  phase: 'loading',
  slug: '',
  token: '',
  name: localStorage.getItem('shmeejay.listenerName') ?? '',
  onAir: false,
  hearing: false,
  nowPlaying: null,
  people: [],
  reactions: [],
  playoutMs: 500,
  clockSynced: false,
  clockRttMs: 0,
  volume: 0.9,
  identity: '',
  roles: [],
  roomScene: defaultScene(),
  look: {},
  prefs: loadJson(PREFS, { flashLimiter: true, batterySaver: phone }),
  immersive: false,
  guestKey: '',
  requests: [],
  requestsOpen: false,
  sync: null,
}));

const set = useListener.setState;
const get = useListener.getState;

let lk: Room | null = null;
let clock: RoomClock | null = null;
let ctx: AudioContext | null = null;
let gain: GainNode | null = null;
/** Fades the broadcast out while a sync-lane video plays. */
let laneGain: GainNode | null = null;
/** The room audio before this listener's volume: what the visuals analyse. */
let pre: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let statsTimer = 0;
let reactionId = 0;
let lastReactionAt = 0;
const frames: BeatFrame[] = [];
let djTrack: RemoteTrack | null = null;
let mediaEl: HTMLAudioElement | null = null;
let lastStats: { jbDelay: number; jbCount: number } | null = null;
let jitterMs = JITTER_TARGET_MS;
let rttMs = 0;

export function listenerClock(): RoomClock | null {
  return clock;
}

export function listenerMediaRoom(): Room | null {
  return lk;
}

export function listenerAnalyser(): AnalyserNode | null {
  return analyser;
}

export async function loadRoom(): Promise<void> {
  const m = /^\/r\/([a-z0-9-]+)/.exec(location.pathname);
  const token = new URLSearchParams(location.search).get('t') ?? '';
  if (!m || !token) {
    set({ phase: 'notfound' });
    return;
  }
  set({ slug: m[1], token, look: loadJson<Look>(lookKey(m[1]), {}) });
  try {
    const room = await roomApi.get(m[1], { token });
    document.title = `${room.name} · ShmeeJay`;
    set({ phase: 'join', room });
  } catch (err) {
    set({ phase: (err as { status?: number }).status === 404 ? 'notfound' : 'error', error: (err as Error).message });
  }
}

function people(): Person[] {
  if (!lk) return [];
  return [lk.localParticipant, ...lk.remoteParticipants.values()].map((p) => ({
    identity: p.identity,
    name: p.name || p.identity,
    dj: rolesOf(p.metadata).includes('dj'),
  }));
}

/** Join from the Listen tap (browsers need a gesture before they play audio). */
export async function join(name: string, passcode: string): Promise<void> {
  const { slug, token } = get();
  name = name.trim();
  if (!name) return;
  localStorage.setItem('shmeejay.listenerName', name);
  set({ phase: 'connecting', name, error: undefined });
  ctx = new AudioContext({ latencyHint: 'playback' });
  void ctx.resume();
  pre = ctx.createGain();
  laneGain = ctx.createGain();
  laneGain.connect(pre);
  gain = ctx.createGain();
  gain.gain.value = get().volume ** 2;
  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.5;
  pre.connect(analyser);
  pre.connect(gain).connect(ctx.destination);
  try {
    const res = await roomApi.join(slug, { name, t: token, passcode });
    const room = new Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true });
    const refresh = () => set({ people: people() });
    room
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ParticipantMetadataChanged, () => {
        refresh();
        set({ roles: rolesOf(room.localParticipant.metadata) });
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, participant: RemoteParticipant) => {
        if (track.kind !== Track.Kind.Audio || !rolesOf(participant.metadata).includes('dj')) return;
        playTrack(track);
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track === djTrack) stopAudio();
      })
      .on(RoomEvent.DataReceived, (payload, participant) => {
        const m = decode(payload);
        if (m && !participant && fromServer(m) && m.type === 'request') {
          upsertRequest(m.request);
          return;
        }
        if (!m || !participant || !trusted(m, rolesOf(participant.metadata))) return;
        if (m.type === 'scene') receiveScene(m.scene, m.at, participant.identity, rolesOf(participant.metadata));
        else onMessage(m, participant.name || 'Someone');
      })
      .on(RoomEvent.Disconnected, () => {
        if (lk !== room) return;
        stopAudio();
        window.clearInterval(statsTimer);
        window.clearInterval(sceneTimer);
        endSync();
        clock?.stop();
        set({ phase: 'error', error: 'Disconnected from the room. Reload to rejoin at the live point.' });
      });
    // Lyrics can be long, so the DJ sends them as text streams.
    room.registerTextStreamHandler('lyrics', async (reader, info) => {
      const from = room.remoteParticipants.get(info.identity);
      if (!from || !rolesOf(from.metadata).includes('dj')) return;
      const text = await reader.readAll().catch(() => '');
      if (text.length > 400_000) return;
      const m = decode(new TextEncoder().encode(text));
      if (m?.type === 'lyrics') receiveLyrics(m.doc);
    });
    await room.connect(res.url, res.token);
    lk = room;
    clock = new RoomClock(clockUrl());
    clock.onChange(() => set({ clockSynced: clock!.synced, clockRttMs: clock!.rtt }));
    clock.start();
    set({
      phase: 'in', room: res.room, onAir: res.room.live, people: people(), identity: res.identity,
      roles: rolesOf(room.localParticipant.metadata), guestKey: res.guestKey ?? '',
    });
    void loadRequests();
    statsTimer = window.setInterval(() => void measure(), 1000);
    sceneTimer = window.setInterval(applyPendingScenes, 20);
  } catch (err) {
    set({ phase: 'join', error: (err as Error).message });
  }
}

function playTrack(track: RemoteTrack) {
  if (!ctx || !pre) return;
  stopAudio();
  djTrack = track;
  const receiver = track.receiver as (RTCRtpReceiver & { jitterBufferTarget?: number | null }) | undefined;
  if (receiver && 'jitterBufferTarget' in receiver) receiver.jitterBufferTarget = JITTER_TARGET_MS;
  const stream = new MediaStream([track.mediaStreamTrack]);
  // Chrome only feeds a remote WebRTC stream into Web Audio while a media element plays it too.
  mediaEl = new Audio();
  mediaEl.muted = true;
  mediaEl.srcObject = stream;
  void mediaEl.play().catch(() => {});
  ctx.createMediaStreamSource(stream).connect(laneGain!);
  set({ hearing: true });
}

function stopAudio() {
  djTrack = null;
  if (mediaEl) {
    mediaEl.srcObject = null;
    mediaEl = null;
  }
  frames.length = 0;
  set({ hearing: false });
}

function onMessage(m: RoomMessage, from: string) {
  switch (m.type) {
    case 'beat':
      m.frame.ly = sanitizeRefs(m.frame.ly);
      frames.push(m.frame);
      // Frames arrive unordered; keep the last ~3 s sorted by time.
      frames.sort((a, b) => a.at - b.at);
      if (frames.length > 120) frames.splice(0, frames.length - 120);
      break;
    case 'nowPlaying':
      set({ nowPlaying: m.nowPlaying });
      break;
    case 'onAir':
      set({ onAir: m.onAir });
      if (!m.onAir) set({ nowPlaying: null });
      break;
    case 'reaction':
      showReaction(m.reaction.emoji, from);
      break;
    case 'libraryAnswer':
      libraryWaiters.get(m.id)?.(Array.isArray(m.hits) ? m.hits.slice(0, 5) : []);
      libraryWaiters.delete(m.id);
      break;
    case 'syncCue':
      if (m.cue) startSync(m.cue);
      else endSync();
      break;
    case 'syncLyrics':
      syncLyrics = typeof m.id === 'string' ? { id: m.id, offsetMs: Number(m.offsetMs) || 0 } : null;
      break;
  }
}

function showReaction(emoji: string, from: string) {
  const id = ++reactionId;
  set({ reactions: [...get().reactions.slice(-20), { id, emoji, from }] });
  window.setTimeout(() => set({ reactions: get().reactions.filter((r) => r.id !== id) }), 4000);
}

export function react(emoji: string): void {
  if (!lk || Date.now() - lastReactionAt < 400) return;
  lastReactionAt = Date.now();
  const m: RoomMessage = { type: 'reaction', reaction: { emoji } };
  void lk.localParticipant.publishData(encode(m), { reliable: true, topic: 'reaction' }).catch(() => {});
  showReaction(emoji, get().name);
}

export function setVolume(v: number): void {
  set({ volume: v });
  // Volume is after the analyser, so it doesn't change the visuals.
  if (gain && ctx) gain.gain.setTargetAtTime(v * v, ctx.currentTime, 0.02);
  lane?.setVolume(v * v * 100);
}

/**
 * Playout delay: the DJ's uplink (sent in each beat frame), this listener's
 * half round trip from the media server, the jitter buffer, and the output.
 */
async function measure() {
  const report = await djTrack?.getRTCStatsReport();
  report?.forEach((st) => {
    if (st.type === 'inbound-rtp' && st.kind === 'audio' && typeof st.jitterBufferDelay === 'number') {
      if (lastStats && st.jitterBufferEmittedCount > lastStats.jbCount) {
        jitterMs = ((st.jitterBufferDelay - lastStats.jbDelay) / (st.jitterBufferEmittedCount - lastStats.jbCount)) * 1000;
      }
      lastStats = { jbDelay: st.jitterBufferDelay, jbCount: st.jitterBufferEmittedCount };
    }
    if (st.type === 'candidate-pair' && st.nominated && typeof st.currentRoundTripTime === 'number') rttMs = st.currentRoundTripTime * 1000;
  });
  const up = frames.length ? frames[frames.length - 1].upMs : 40;
  const out = ctx ? ((ctx as AudioContext & { outputLatency?: number }).outputLatency || ctx.baseLatency || 0) * 1000 : 0;
  set({ playoutMs: up + rttMs / 2 + jitterMs + PIPELINE_MS + out });
}

/** The beat frame describing what this listener hears right now, and how long ago it applied. */
export function heardFrame(): { frame: BeatFrame; sinceMs: number } | null {
  if (!clock || frames.length === 0) return null;
  const heardAt = clock.now() - get().playoutMs;
  let pick: BeatFrame | null = null;
  for (const f of frames) {
    if (f.at <= heardAt) pick = f;
    else break;
  }
  if (!pick) return null;
  return { frame: pick, sinceMs: heardAt - pick.at };
}

// ---- Visuals ----

let sceneTimer = 0;
/** The newest accepted room scene, which may not be heard yet. */
let latestScene: VisualScene = defaultScene();
const pendingScenes: { scene: VisualScene; at: number }[] = [];

function heardRoomTime(): number | null {
  if (!clock?.synced || !get().hearing) return null;
  return clock.now() - get().playoutMs;
}

function receiveScene(raw: unknown, at: number, identity: string, roles: Role[]) {
  const incoming = sanitizeScene(raw);
  if (!incoming) return;
  const next = acceptScene(latestScene, incoming, { identity, roles });
  if (!next) return;
  latestScene = next;
  pendingScenes.push({ scene: next, at: typeof at === 'number' ? at : 0 });
  applyPendingScenes();
}

/** Scene changes land when this listener hears the moment the DJ made them. */
function applyPendingScenes() {
  if (!pendingScenes.length) return;
  const heard = heardRoomTime();
  let apply: VisualScene | null = null;
  while (pendingScenes.length && (heard === null || pendingScenes[0].at <= heard)) apply = pendingScenes.shift()!.scene;
  if (apply) set({ roomScene: apply });
}

function saveLook(look: Look) {
  set({ look });
  localStorage.setItem(lookKey(get().slug), JSON.stringify(look));
}

export function changeLook(fn: (look: Look, shown: VisualScene) => Look): void {
  const { look, roomScene } = get();
  saveLook(fn(look, effectiveScene(roomScene, look)));
}

/** Pick a preset for this listener only. */
export function choosePreset(name: string): void {
  changeLook((look, shown) => ({ ...look, scene: { ...applyPreset(shown, name), auto: false } }));
}

/** Drop this listener's changes and show the room scene (lyrics placement stays: it's for reading). */
export function followRoom(): void {
  const { lyrics } = get().look;
  saveLook(lyrics ? { lyrics } : {});
}

export function setPrefs(p: Partial<ListenerState['prefs']>): void {
  const prefs = { ...get().prefs, ...p };
  set({ prefs });
  localStorage.setItem(PREFS, JSON.stringify(prefs));
}

export function mayChangeForEveryone(): boolean {
  return canSetForEveryone(latestScene, get().roles);
}

/** Push what this listener sees to the whole room (VJs, or everyone when the DJ allows). */
export function setForEveryone(): void {
  if (!lk || !mayChangeForEveryone()) return;
  const { look, roomScene, identity } = get();
  const shown = effectiveScene(roomScene, look);
  const scene: VisualScene = { ...shown, version: latestScene.version + 1, ownerId: identity, locked: latestScene.locked, open: latestScene.open, blackout: false };
  const m: RoomMessage = { type: 'scene', scene, at: 0 };
  void lk.localParticipant.publishData(encode(m), { reliable: true, topic: 'scene' }).catch(() => {});
  latestScene = scene;
  pendingScenes.length = 0;
  set({ roomScene: scene });
  followRoom();
}

let lastAuto = 0;

/** Where the beat is in the audio this listener hears now. */
function heardBeat(): BeatPosition | null {
  // The beat feed follows the DJ's decks, which only the DJ hears during a video.
  if (get().sync) return null;
  const h = heardFrame();
  if (!h || h.frame.bpm <= 0) return null;
  const { beatPhase, barPhase } = extrapolatePhase(h.frame, h.sinceMs);
  return { bpm: h.frame.bpm, beatPhase, barPhase, phraseBeat: h.frame.phraseBeat + (h.sinceMs / 60000) * h.frame.bpm };
}

export const listenerSource: VisualSource = {
  scene: () => effectiveScene(get().roomScene, get().look),
  beat: heardBeat,
  analyser: () => analyser,
  audio: () => (ctx && pre ? { ctx, node: pre } : null),
  onFrame(inputs: TrackerOutput) {
    // A listener's own scene runs its own Auto mode.
    const own = get().look.scene;
    if (own?.auto && inputs.phraseChange && Date.now() - lastAuto > 4000) {
      lastAuto = Date.now();
      changeLook((look) => ({ ...look, scene: autoAdvance(own) }));
    }
  },
};

/** Test hook: the received frames. */
export function receivedFrames(): readonly BeatFrame[] {
  return frames;
}

// ---- Requests ----

function upsertRequest(q: SongRequest) {
  const list = get().requests;
  const i = list.findIndex((x) => x.id === q.id);
  // Server broadcasts leave out decline reasons; keep the one this listener was sent.
  const mine = i >= 0 ? list[i] : null;
  const next = { ...q, declineReason: q.declineReason || (q.status === 'declined' ? mine?.declineReason : undefined) };
  set({ requests: i < 0 ? [...list, next] : list.map((x, j) => (j === i ? next : x)) });
  // The requester's own copy has the reason: fetch it when theirs is declined.
  if (q.from === get().identity && q.status === 'declined' && !next.declineReason) void loadRequests();
}

export async function loadRequests(): Promise<void> {
  const { slug, token, guestKey } = get();
  try {
    const { requests } = await roomApi.requests(slug, { token, guestKey });
    set({ requests });
  } catch {
    // The list fills in from live updates.
  }
}

export function resolveInput(input: string): Promise<Resolved> {
  const { slug, token } = get();
  return roomApi.resolve(slug, token, input);
}

let libraryQueryId = 0;
const libraryWaiters = new Map<number, (hits: LibraryHit[]) => void>();

/** Ask the DJ's app whether its library has this (typed text or a resolved song). */
export function queryLibrary(q: { text?: string; song?: { title: string; artist: string; durationMs?: number } }): Promise<LibraryHit[]> {
  const djs = people().filter((p) => p.dj && p.identity !== get().identity);
  if (!lk || !djs.length) return Promise.resolve([]);
  const id = ++libraryQueryId;
  const m: RoomMessage = { type: 'libraryQuery', id, ...q };
  void lk.localParticipant
    .publishData(encode(m), { reliable: true, topic: 'libraryQuery', destinationIdentities: djs.map((p) => p.identity) })
    .catch(() => {});
  return new Promise((resolve) => {
    libraryWaiters.set(id, resolve);
    window.setTimeout(() => {
      if (libraryWaiters.delete(id)) resolve([]);
    }, 2000);
  });
}

export async function sendRequest(body: NewRequest): Promise<SongRequest> {
  const { slug, token, guestKey } = get();
  const q = await roomApi.request(slug, token, guestKey, body);
  upsertRequest(q);
  return q;
}

export async function vote(id: string, up: boolean): Promise<void> {
  const { slug, token, guestKey } = get();
  upsertRequest(await roomApi.vote(slug, token, guestKey, id, up));
}

export function setRequestsOpen(open: boolean): void {
  set({ requestsOpen: open });
}

// ---- The sync lane ----

let lane: SyncLane | null = null;
let laneHost: HTMLElement | null = null;
const LANE_FADE_S = 0.6;

/** The video stage gives the lane somewhere to put the player. */
export function attachSyncHost(el: HTMLElement | null): void {
  laneHost = el;
  const cue = get().sync;
  if (el && cue && !lane) startSync(cue);
}

export function syncLane(): SyncLane | null {
  return lane;
}

function fadeBroadcast(on: boolean) {
  if (laneGain && ctx) laneGain.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, LANE_FADE_S / 3);
}

function startSync(cue: SyncCue) {
  set({ sync: cue });
  if (!laneHost || !clock) return;
  lane ??= new SyncLane(laneHost, () => clock!.now(), (c) => {
    // The video ended here: back to the broadcast.
    if (get().sync?.startAt === c.startAt) endSync();
  });
  lane.setVolume(get().volume ** 2 * 100);
  void lane.load(cue);
  // The broadcast fades out as the video starts.
  const wait = Math.max(0, cue.startAt - clock.now());
  window.setTimeout(() => {
    if (get().sync === cue) fadeBroadcast(false);
  }, wait);
}

function endSync() {
  lane?.stop();
  fadeBroadcast(true);
  syncLyrics = null;
  set({ sync: null });
}

// ---- Lyrics ----

const lyricDocs = new Map<string, LyricDoc>();
/** The sync-lane video's lyrics, timed by this device's own player. */
let syncLyrics: { id: string; offsetMs: number } | null = null;

function receiveLyrics(raw: unknown) {
  const doc = sanitizeDoc(raw);
  if (!doc) return;
  lyricDocs.delete(doc.id);
  lyricDocs.set(doc.id, doc);
  // Keep the last few songs.
  while (lyricDocs.size > 12) lyricDocs.delete(lyricDocs.keys().next().value!);
}

/** The lyrics for what this listener hears right now. */
export function heardLyrics(): ShownLyrics[] {
  if (get().sync) {
    const doc = syncLyrics && lyricDocs.get(syncLyrics.id);
    const t = lane?.playerTime();
    return doc?.synced && t != null ? [{ doc, pos: t * 1000 + syncLyrics!.offsetMs }] : [];
  }
  const h = heardFrame();
  if (!h?.frame.ly) return [];
  return shownLyrics(h.frame.ly, h.sinceMs, (id) => lyricDocs.get(id));
}

export function listenerLyricsLook(): LyricsLook {
  return lyricsLook(get().roomScene, get().look);
}

/** Show, hide, move, or resize the lyrics for this listener only. */
export function setLyricsLook(p: NonNullable<Look['lyrics']>): void {
  changeLook((look) => ({ ...look, lyrics: { ...look.lyrics, ...p } }));
}
