// The DJ's side of requests: the queue (from the room server, kept current by
// the server's data messages), library lookups for listeners, Load to deck,
// Played detection, and the sync lane (Play now / Back to decks).
import { roomApi } from '../room/api';
import type { LibraryHit, NowPlaying, RequestStatus, RoomMessage, Song, SongRequest, SyncCue } from '../room/protocol';
import { getState, update, toast, type ShmeeJayState } from '../state/shmeejay-state';
import { loadTrack } from '../controls/deck-actions';
import type { Track } from '../library/types';
import { findInLibrary, searchLibrary, sameSong } from './match';
import { youTubeId } from './links';
import { SyncLane } from '../sync/lane';
export { sortedQueue } from './queue';
import { djContext, djSend } from '../room/dj-room';

/** Seconds of warning every device gets to preload before a sync-lane start. */
export const SYNC_LEAD_MS = 3000;

function libraryEntries(s: ShmeeJayState) {
  return Object.values(s.library.tracks).map((t) => ({
    id: t.id,
    title: t.title,
    artist: t.artist,
    durationMs: t.durationSec ? Math.round(t.durationSec * 1000) : undefined,
    isrc: t.isrc,
    isOwnTrack: t.isOwnTrack,
  }));
}

/** The library track that is this request's song, if the DJ has it. */
export function libraryTrackFor(s: ShmeeJayState, q: SongRequest): Track | undefined {
  if (!q.song) return undefined;
  const hit = findInLibrary(libraryEntries(s), q.song);
  return hit ? s.library.tracks[hit.id] : undefined;
}

function upsert(q: SongRequest) {
  update((s) => {
    const list = s.room.requests;
    const i = list.findIndex((x) => x.id === q.id);
    if (i < 0) list.push(q);
    // Keep the private decline reason the DJ already has.
    else list[i] = { ...q, declineReason: q.declineReason || (q.status === 'declined' ? list[i].declineReason : undefined) };
  });
}

export async function loadRequests(): Promise<void> {
  const { saved } = djContext();
  if (!saved) return;
  try {
    const { requests } = await roomApi.requests(saved.slug, { secret: saved.hostSecret }, true);
    update((s) => void (s.room.requests = requests));
  } catch (err) {
    toast(`Couldn't load requests: ${(err as Error).message}`);
  }
}

/** A request update from the room server. */
export function onServerRequest(q: SongRequest): void {
  const known = getState().room.requests.some((x) => x.id === q.id);
  upsert(q);
  if (!known && q.status === 'open') toast(`🎵 ${q.fromName} requested ${q.song ? `${q.song.title} – ${q.song.artist}` : `“${q.input}”`}`);
}

/** A listener typing a request asks whether the DJ's library has it. */
export function answerLibraryQuery(m: Extract<RoomMessage, { type: 'libraryQuery' }>, identity: string): void {
  const entries = libraryEntries(getState());
  let found: typeof entries = [];
  if (m.song && typeof m.song.title === 'string') {
    const hit = findInLibrary(entries, { title: m.song.title, artist: String(m.song.artist ?? ''), durationMs: Number(m.song.durationMs) || undefined });
    found = hit ? [hit] : [];
  } else if (typeof m.text === 'string' && m.text.length <= 200) {
    found = searchLibrary(entries, m.text);
  }
  const hits: LibraryHit[] = found.map((t) => ({ title: t.title, artist: t.artist, durationMs: t.durationMs, isOwnTrack: t.isOwnTrack }));
  djSend({ type: 'libraryAnswer', id: m.id, hits }, { reliable: true, to: [identity] });
}

export async function setStatus(q: SongRequest, status: RequestStatus, reason = ''): Promise<void> {
  const { saved } = djContext();
  if (!saved) return;
  try {
    upsert(await roomApi.setRequestStatus(saved.slug, saved.hostSecret, q.id, status, reason));
  } catch (err) {
    toast((err as Error).message);
  }
}

export async function loadToDeck(q: SongRequest, d: 1 | 2): Promise<void> {
  const track = libraryTrackFor(getState(), q);
  if (!track) {
    toast('That song is not in your library.');
    return;
  }
  await loadTrack(d, track.id);
  if (q.status === 'open') void setStatus(q, 'upNext');
}

// ---- Played detection and now playing ----

/** The open or up-next request this song answers, if any. */
export function requestForSong(s: ShmeeJayState, song: Song | undefined, isrc?: string): SongRequest | undefined {
  if (!song) return undefined;
  return s.room.requests.find(
    (q) => (q.status === 'open' || q.status === 'upNext') && q.song && sameSong({ ...q.song, isrc: q.song.isrc }, { ...song, isrc }),
  );
}

/** Called when the live song changes: mark the request it answers Played. */
export function songStarted(q: SongRequest | undefined): void {
  if (q) void setStatus(q, 'played');
}

// ---- The sync lane ----

let lane: SyncLane | null = null;
let laneHost: HTMLElement | null = null;

/** The DJ's Sync window gives the lane somewhere to put the player. */
export function attachSyncHost(el: HTMLElement | null): void {
  laneHost = el;
  if (!el) {
    lane?.stop();
    lane = null;
  }
}

export function syncLane(): SyncLane | null {
  return lane;
}

/** What a request can play in the sync lane, if anything. */
export function syncMedia(q: SongRequest, allowYouTube: boolean): Pick<SyncCue, 'kind' | 'mediaId'> | null {
  const yt = q.song?.links?.youtube ? youTubeId(q.song.links.youtube) : null;
  if (yt && allowYouTube) return { kind: 'youtube', mediaId: yt };
  if (q.song?.links?.soundcloud) return { kind: 'soundcloud', mediaId: q.song.links.soundcloud };
  return null;
}

/** Play now: every device starts the embed SYNC_LEAD_MS from now, and the room's speakers switch to it. */
export function playNow(q: SongRequest): void {
  const { clock, lk } = djContext();
  const st = getState();
  const media = syncMedia(q, st.room.settings?.allowYouTube ?? true);
  if (!media || !clock || !lk || !laneHost) {
    toast(media ? 'Open the room first.' : 'This request has no YouTube or SoundCloud link.');
    return;
  }
  const cue: SyncCue = {
    ...media,
    startAt: Math.round(clock.now() + SYNC_LEAD_MS),
    offsetMs: 0,
    title: q.song ? `${q.song.title} – ${q.song.artist}` : q.input,
    requestId: q.id,
  };
  startCue(cue);
  void setStatus(q, 'played');
}

export function startCue(cue: SyncCue): void {
  const { clock } = djContext();
  if (!clock || !laneHost) return;
  update((s) => void (s.room.sync = cue));
  djSend({ type: 'syncCue', cue }, { reliable: true });
  lane ??= new SyncLane(laneHost, () => clock.now(), (c) => {
    if (getState().room.sync?.startAt === c.startAt) backToDecks();
  });
  void lane.load(cue);
}

/** Back to decks: stop the video everywhere and fade the broadcast back in. */
export function backToDecks(): void {
  lane?.stop();
  if (!getState().room.sync) return;
  update((s) => void (s.room.sync = null));
  djSend({ type: 'syncCue', cue: null }, { reliable: true });
}

/** Now playing while a sync-lane video is on. */
export function syncNowPlaying(s: ShmeeJayState): NowPlaying | null {
  const cue = s.room.sync;
  if (!cue) return null;
  const q = s.room.requests.find((x) => x.id === cue.requestId);
  const [title, artist] = q?.song ? [q.song.title, q.song.artist] : [cue.title ?? 'Video', ''];
  return {
    lane: 'sync',
    source: cue.kind,
    song: { title, artist, artUrl: q?.song?.artUrl, durationMs: q?.song?.durationMs, isOwnTrack: false },
    positionMs: cue.offsetMs,
    at: cue.startAt,
    requestId: cue.requestId,
  };
}
