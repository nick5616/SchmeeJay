// The DJ's side of a room: opens it on the media server, goes ON AIR by
// publishing the master, and sends the beat feed and now-playing info.
import { Room, RoomEvent, Track, type LocalTrackPublication, type RemoteParticipant } from 'livekit-client';
import { roomApi, savedRooms, saveRoom, ApiError, type RoomSettings, type SavedRoom } from './api';
import { RoomClock, clockUrl } from './clock';
import { decode, encode, fromServer, rolesOf, trusted, type NowPlaying, type RoomMessage, type SourceId } from './protocol';
import { answerLibraryQuery, backToDecks, loadRequests, onServerRequest, requestForSong, songStarted, syncNowPlaying } from '../requests/dj-requests';
import { bandEnergy, beatFrame, deckNow as deckNowOf, liveDeck } from './beat-feed';
import { ensureSent, lyricRefs, sendSyncLyrics, splitTitle } from '../lyrics/dj-lyrics';
import { getEngine } from '../audio/engine';
import { getState, update, toast, deckTrack, useStore, type RoomParticipant } from '../state/shmeejay-state';
import { acceptScene, sanitizeScene, withLyricsLayer, type VisualScene } from '../visuals/scene';
import type { Track as LibraryTrack } from '../library/types';

const BEAT_HZ = 30;
/** A track must be live this long before it goes in the session's tracklist. */
const TRACKLIST_DWELL_MS = 15000;

let lk: Room | null = null;
let saved: SavedRoom | null = null;
let clock: RoomClock | null = null;
let publication: LocalTrackPublication | null = null;
let feedTimer = 0;
let infoTimer = 0;
let upMs = 40;
let reactionId = 0;

export function roomClock(): RoomClock | null {
  return clock;
}

function participants(): RoomParticipant[] {
  if (!lk) return [];
  const all = [lk.localParticipant, ...lk.remoteParticipants.values()];
  return all.map((p) => ({ identity: p.identity, name: p.name || p.identity, roles: rolesOf(p.metadata) }));
}

function syncParticipants() {
  update((s) => void (s.room.participants = participants()));
}

/** For the requests module: the open room. */
export function djContext() {
  return { lk, saved, clock };
}

export function djSend(m: RoomMessage, opts: { reliable: boolean; to?: string[] }) {
  send(m, opts);
}

function send(m: RoomMessage, opts: { reliable: boolean; to?: string[] }) {
  if (!lk || lk.state !== 'connected') return;
  void lk.localParticipant
    .publishData(encode(m), { reliable: opts.reliable, topic: m.type, destinationIdentities: opts.to })
    .catch(() => {});
}

function fail(err: unknown) {
  const msg = err instanceof ApiError || err instanceof Error ? err.message : String(err);
  update((s) => {
    s.room.status = 'error';
    s.room.error = msg;
    s.room.busy = false;
  });
}

export async function createRoom(name: string): Promise<void> {
  update((s) => {
    s.room.status = 'connecting';
    s.room.error = undefined;
  });
  try {
    const r = await roomApi.create(name);
    saveRoom({ slug: r.slug, name: r.name, hostSecret: r.hostSecret });
    await openRoom(r.slug);
  } catch (err) {
    fail(err);
  }
}

export async function openRoom(slug: string): Promise<void> {
  const entry = savedRooms().find((r) => r.slug === slug);
  if (!entry) {
    fail(new Error('This browser has no host key for that room.'));
    return;
  }
  await closeRoom();
  saved = entry;
  update((s) => {
    s.room.status = 'connecting';
    s.room.error = undefined;
  });
  try {
    const join = await roomApi.join(slug, { name: getState().room.djName || 'DJ' }, entry.hostSecret);
    const room = new Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true });
    room
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
        syncParticipants();
        // Late joiners get the current state right away.
        const st = getState().room;
        send({ type: 'onAir', onAir: st.onAir, sessionId: st.sessionId }, { reliable: true, to: [p.identity] });
        if (lastNowPlaying) send({ type: 'nowPlaying', nowPlaying: lastNowPlaying }, { reliable: true, to: [p.identity] });
        send({ type: 'scene', scene: getState().visuals.scene, at: 0 }, { reliable: true, to: [p.identity] });
        const cue = getState().room.sync;
        if (cue) {
          send({ type: 'syncCue', cue }, { reliable: true, to: [p.identity] });
          sendSyncLyrics([p.identity]);
        }
      })
      .on(RoomEvent.ParticipantDisconnected, syncParticipants)
      .on(RoomEvent.ParticipantMetadataChanged, syncParticipants)
      .on(RoomEvent.DataReceived, (payload, participant) => {
        const m = decode(payload);
        if (m && !participant && fromServer(m) && m.type === 'request') {
          onServerRequest(m.request);
          return;
        }
        if (!m || !participant || !trusted(m, rolesOf(participant.metadata))) return;
        if (m.type === 'libraryQuery') answerLibraryQuery(m, participant.identity);
        if (m.type === 'reaction') showReaction(m.reaction.emoji, participant.name || 'Someone');
        if (m.type === 'scene') receiveScene(m.scene, participant.identity, rolesOf(participant.metadata));
      })
      .on(RoomEvent.Disconnected, () => {
        if (lk !== room) return;
        stopFeeds();
        update((s) => {
          s.room.status = 'error';
          s.room.error = 'Disconnected from the media server.';
          s.room.onAir = false;
        });
      });
    await room.connect(join.url, join.token);
    lk = room;
    clock = new RoomClock(clockUrl());
    clock.onChange(() => update((s) => void (s.room.clock = { synced: clock!.synced, rttMs: clock!.rtt })));
    clock.start();
    update((s) => {
      s.room.status = 'open';
      s.room.slug = join.room.slug;
      s.room.name = join.room.name;
      s.room.inviteToken = join.room.host?.inviteToken;
      s.room.settings = join.room.settings;
      s.room.sessionId = join.room.liveSessionId;
      s.room.onAir = false;
    });
    syncParticipants();
    void loadRequests();
    // Everyone gets this DJ's scene, newer than any left from before.
    stampScene((sc) => mirrorSettings(sc, join.room.settings));
  } catch (err) {
    fail(err);
  }
}

export async function closeRoom(): Promise<void> {
  backToDecks();
  if (getState().room.onAir) await setOnAir(false);
  stopFeeds();
  clock?.stop();
  clock = null;
  const room = lk;
  lk = null;
  await room?.disconnect();
  update((s) => {
    s.room.status = 'none';
    s.room.participants = [];
    s.room.onAir = false;
  });
}

export async function rotateLink(): Promise<void> {
  if (!saved) return;
  try {
    const v = await roomApi.rotate(saved.slug, saved.hostSecret);
    update((s) => void (s.room.inviteToken = v.host?.inviteToken));
    toast('New link made. The old link no longer works.');
  } catch (err) {
    toast((err as Error).message);
  }
}

export async function updateRoomSettings(body: Parameters<typeof roomApi.settings>[2]): Promise<void> {
  if (!saved) return;
  try {
    const v = await roomApi.settings(saved.slug, saved.hostSecret, body);
    update((s) => void (s.room.settings = v.settings));
    const sc = getState().visuals.scene;
    if (JSON.stringify(mirrorSettings(sc, v.settings)) !== JSON.stringify(sc)) stampScene((x) => mirrorSettings(x, v.settings));
  } catch (err) {
    toast((err as Error).message);
  }
}

/**
 * Room settings that listeners need live travel in the scene (listeners only
 * get settings when they join): who may change it, and whether lyrics show.
 */
function mirrorSettings(sc: VisualScene, st: RoomSettings): VisualScene {
  const lyricsOn = st.lyricsOnByDefault !== false;
  return {
    ...sc,
    open: !!st.listenersCanSetRoomVisuals,
    layers: withLyricsLayer(sc.layers).map((l) => (l.type === 'lyrics' && l.opacity > 0 !== lyricsOn ? { ...l, opacity: lyricsOn ? 1 : 0 } : l)),
  };
}

/** Go ON AIR: start a session and publish the master. Off: stop publishing and end it. */
export async function setOnAir(on: boolean): Promise<void> {
  const engine = getEngine();
  if (!lk || !saved || getState().room.busy) return;
  if (on && !engine) {
    toast('Start the audio first.');
    return;
  }
  update((s) => void (s.room.busy = true));
  try {
    if (on) {
      const sess = await roomApi.startSession(saved.slug, saved.hostSecret);
      const track = engine!.broadcast.getAudioTracks()[0];
      publication = await lk.localParticipant.publishTrack(track, {
        name: 'master',
        source: Track.Source.Unknown,
        // Music, not speech: stereo, high bitrate, no silence suppression or redundancy tricks.
        forceStereo: true,
        dtx: false,
        red: false,
        audioPreset: { maxBitrate: 160_000 },
        stopMicTrackOnMute: false,
      });
      update((s) => {
        s.room.onAir = true;
        s.room.sessionId = sess.id;
      });
      send({ type: 'onAir', onAir: true, sessionId: sess.id }, { reliable: true });
      startFeeds();
    } else {
      stopFeeds();
      if (publication?.track) await lk.localParticipant.unpublishTrack(publication.track, false);
      publication = null;
      await roomApi.endSession(saved.slug, saved.hostSecret).catch(() => {});
      update((s) => {
        s.room.onAir = false;
        s.room.sessionId = undefined;
      });
      send({ type: 'onAir', onAir: false }, { reliable: true });
      send({ type: 'nowPlaying', nowPlaying: null }, { reliable: true });
      lastNowPlaying = null;
    }
  } catch (err) {
    toast(`ON AIR failed: ${(err as Error).message}`);
  } finally {
    update((s) => void (s.room.busy = false));
  }
}

function showReaction(emoji: string, from: string) {
  const id = ++reactionId;
  update((s) => {
    s.room.reactions.push({ id, emoji, from, at: Date.now() });
    if (s.room.reactions.length > 30) s.room.reactions.shift();
  });
  window.setTimeout(() => update((s) => void (s.room.reactions = s.room.reactions.filter((r) => r.id !== id))), 4000);
}

// ---- Beat feed and now playing ----

let spectrum: Uint8Array<ArrayBuffer> | null = null;
let lastNowPlaying: NowPlaying | null = null;
let lastKey = '';
let lastSong: { title: string; artist: string; deck: 1 | 2; requestId?: string } | null = null;
let candidate: { key: string; since: number; logged: boolean; title: string; artist: string; source: SourceId; own: boolean; by?: string } | null = null;
const artCache = new Map<string, string>();

function startFeeds() {
  stopFeeds();
  lastKey = '';
  lastSong = null;
  feedTimer = window.setInterval(sendBeat, 1000 / BEAT_HZ);
  infoTimer = window.setInterval(() => {
    void sendNowPlaying();
    void measureUplink();
  }, 1000);
  void sendNowPlaying();
}

function stopFeeds() {
  window.clearInterval(feedTimer);
  window.clearInterval(infoTimer);
  feedTimer = 0;
  infoTimer = 0;
}

const deckNow = () => deckNowOf(getEngine()!);

function sendBeat() {
  const e = getEngine();
  if (!e || !clock) return;
  spectrum ??= new Uint8Array(e.master.frequencyBinCount);
  e.master.getByteFrequencyData(spectrum);
  const at = clock.roomTimeOfContext(e.ctx, e.heardTime());
  const s = getState();
  const frame = beatFrame(s, deckNow(), at, bandEnergy(spectrum, e.ctx.sampleRate), upMs);
  const ly = lyricRefs(s);
  if (ly.length) {
    // The lyrics go out (once per listener) before the first frame that points at them.
    ensureSent(ly.map((r) => r.id));
    frame.ly = ly;
  }
  send({ type: 'beat', frame }, { reliable: false });
}

async function measureUplink() {
  const report = await publication?.track?.getRTCStatsReport();
  report?.forEach((st) => {
    if (st.type === 'candidate-pair' && st.nominated && typeof st.currentRoundTripTime === 'number') {
      // 20 ms Opus frame plus half the round trip to the media server.
      upMs = 20 + (st.currentRoundTripTime * 1000) / 2;
    }
  });
}

async function smallArt(track: LibraryTrack): Promise<string | undefined> {
  if (!track.artwork) return undefined;
  const hit = artCache.get(track.id);
  if (hit) return hit;
  try {
    const bmp = await createImageBitmap(track.artwork, { resizeWidth: 160, resizeHeight: 160, resizeQuality: 'high' });
    const canvas = new OffscreenCanvas(160, 160);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    const url = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.readAsDataURL(blob);
    });
    // Data messages should stay small; skip art that's still too big.
    if (url.length > 12000) return undefined;
    artCache.set(track.id, url);
    return url;
  } catch {
    return undefined;
  }
}

async function sendNowPlaying() {
  const e = getEngine();
  if (!e || !clock || !saved) return;
  const s = getState();
  const decks = deckNow();
  const d = liveDeck(s, decks);
  let np: NowPlaying | null = syncNowPlaying(s);
  if (np) {
    // A sync-lane video is on.
  } else if (d) {
    const track = deckTrack(s, d);
    if (track) {
      np = {
        lane: 'broadcast',
        source: d === 1 ? 'deck1' : 'deck2',
        song: {
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationMs: track.durationSec ? Math.round(track.durationSec * 1000) : undefined,
          isOwnTrack: track.isOwnTrack,
          artUrl: await smallArt(track),
        },
        positionMs: Math.round(decks[d].sec * 1000),
        at: clock.roomTimeOfContext(e.ctx, e.heardTime()),
        requestId: track.title === lastSong?.title && track.artist === lastSong.artist && d === lastSong.deck ? lastSong.requestId : undefined,
      };
      if (!lastSong || lastSong.title !== track.title || lastSong.artist !== track.artist || lastSong.deck !== d) {
        // A new song went live: does it answer a request?
        const q = requestForSong(s, np.song, track.isrc);
        lastSong = { title: track.title, artist: track.artist, deck: d, requestId: q?.id };
        np.requestId = q?.id;
        songStarted(q);
      }
    }
  } else {
    for (const n of [1, 2] as const) {
      const l = s.mixer.live[n];
      if (l.status === 'on' && l.fader > 0.05 && l.source.kind !== 'none') {
        // The DJ types what's playing ("Artist - Title"); otherwise the input's name.
        const typed = l.title.trim() ? splitTitle(l.title) : null;
        np = {
          lane: 'broadcast',
          source: n === 1 ? 'live1' : 'live2',
          song: { title: typed?.title || l.source.label || `Live input ${n}`, artist: typed?.artist ?? '', isOwnTrack: false },
          positionMs: 0,
          at: clock.now(),
        };
        break;
      }
    }
  }
  const key = np ? `${np.source}:${np.song?.title}:${np.song?.artist}:${np.requestId ?? ''}` : '';
  if (key !== lastKey) {
    lastKey = key;
    lastNowPlaying = np;
    send({ type: 'nowPlaying', nowPlaying: np }, { reliable: true });
    const by = np?.requestId ? s.room.requests.find((q) => q.id === np!.requestId)?.fromName : undefined;
    candidate = np?.song
      ? { key, since: Date.now(), logged: false, title: np.song.title, artist: np.song.artist, source: np.source, own: np.song.isOwnTrack, by }
      : null;
  } else if (np) {
    lastNowPlaying = np;
  }
  if (candidate && !candidate.logged && Date.now() - candidate.since >= TRACKLIST_DWELL_MS) {
    candidate.logged = true;
    const c = candidate;
    void roomApi
      .addPlay(saved.slug, saved.hostSecret, { title: c.title, artist: c.artist, source: c.source, isOwnTrack: c.own, at: c.since, requestedBy: c.by })
      .catch(() => {});
  }
}

// ---- Visual scene ----

/** Scene versions follow the room clock, so a DJ who reloads still outranks older scenes. */
export function sceneVersion(current: number): number {
  return Math.max(current + 1, Math.round(clock?.synced ? clock.now() : Date.now()));
}

/** Set the room scene as this DJ. */
export function stampScene(fn: (s: VisualScene) => VisualScene): void {
  const cur = getState().visuals.scene;
  const next = { ...fn(cur), version: sceneVersion(cur.version), ownerId: lk?.localParticipant.identity || 'dj' };
  update((s) => void (s.visuals.scene = next));
}

function receiveScene(raw: unknown, identity: string, roles: ReturnType<typeof rolesOf>) {
  const incoming = sanitizeScene(raw);
  if (!incoming) return;
  const next = acceptScene(getState().visuals.scene, incoming, { identity, roles });
  if (next) update((s) => void (s.visuals.scene = next));
}

// The DJ's own scene changes go to the room, timed to when the DJ saw them.
useStore.subscribe(
  (s) => s.visuals.scene,
  (scene) => {
    if (!lk || scene.ownerId !== lk.localParticipant.identity) return;
    const e = getEngine();
    const at = e && clock?.synced ? clock.roomTimeOfContext(e.ctx, e.heardTime()) : 0;
    send({ type: 'scene', scene, at }, { reliable: true });
  },
);

/** Make a listener a VJ, who may change the room visuals, or take it back. */
export async function setVj(identity: string, vj: boolean): Promise<void> {
  if (!saved) return;
  try {
    await roomApi.setRoles(saved.slug, saved.hostSecret, identity, vj);
  } catch (err) {
    toast((err as Error).message);
  }
}

/** For tests and the panel: the media room, when open. */
export function mediaRoom(): Room | null {
  return lk;
}
