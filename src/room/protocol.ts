import type { VisualScene } from '../visuals/scene';
import type { LyricDoc } from '../lyrics/lrc';

// Messages on the media server's data channel. `beat` is lossy and unordered
// (a late frame is useless); everything else is reliable and ordered.

export type RoomTime = number; // ms on the shared room clock
export type Role = 'host' | 'dj' | 'vj' | 'listener' | 'singer';
export type Lane = 'broadcast' | 'sync';
export type SourceId = 'deck1' | 'deck2' | 'live1' | 'live2' | 'youtube' | 'soundcloud';

export interface Song {
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  isrc?: string;
  /** Small JPEG data URL, so it fits in one data message. */
  artUrl?: string;
  isOwnTrack: boolean;
  links?: Partial<Record<'tidal' | 'spotify' | 'apple' | 'youtube' | 'soundcloud', string>>;
}

export type PlayableVia = 'deck' | 'tidal' | 'youtube' | 'soundcloud' | 'none';
export type RequestStatus = 'open' | 'upNext' | 'played' | 'declined' | 'saved';

export interface SongRequest {
  id: string;
  /** Requester's identity in the media room. */
  from: string;
  fromName: string;
  input: string;
  song?: Song;
  playableVia: PlayableVia[];
  note?: string;
  dedicateTo?: string;
  when: 'next' | 'whenever';
  upvotes: string[];
  status: RequestStatus;
  /** Only the requester and the host see it. */
  declineReason?: string;
  createdAt: number;
  updatedAt: number;
}

export const DECLINE_REASONS = ['Not tonight', "Doesn't fit the set", "Can't play this one"] as const;

/** A song in the DJ's library, offered to a listener while they type a request. */
export interface LibraryHit {
  title: string;
  artist: string;
  durationMs?: number;
  isOwnTrack: boolean;
}

/** Everyone plays this embeddable media from `startAt` (room time), `offsetMs` in. */
export interface SyncCue {
  kind: 'youtube' | 'soundcloud';
  mediaId: string;
  startAt: RoomTime;
  offsetMs: number;
  title?: string;
  requestId?: string;
}

export interface NowPlaying {
  lane: Lane;
  source: SourceId;
  song?: Song;
  positionMs: number;
  at: RoomTime;
  requestId?: string;
}

export interface BeatFrame {
  /** Room time at which the DJ's master rendered the audio this frame describes. */
  at: RoomTime;
  bpm: number;
  beatPhase: number;
  barPhase: number;
  phraseBeat: number;
  liveDeck: 1 | 2 | null;
  crossfader: number;
  energy: [low: number, mid: number, high: number];
  /** DJ side delay into the media server (encode plus half the publisher round trip), ms. */
  upMs: number;
  /** Lyrics audible in this frame's audio: where each source is in its lyrics. */
  ly?: LyricRef[];
}

/** One source's place in its lyrics, at a beat frame's time. */
export interface LyricRef {
  /** LyricDoc id (the DJ sends the doc as a `lyrics` message first). */
  id: string;
  /** Position in the lyrics, ms (offset already applied). */
  ms: number;
  /** How fast the position moves: the deck's tempo, 0 when stopped. */
  rate: number;
  /** How much of the master this source is, 0..1 (faders and crossfader). */
  w: number;
}

export interface Reaction {
  emoji: string;
}

export type RoomMessage =
  | { type: 'beat'; frame: BeatFrame }
  | { type: 'nowPlaying'; nowPlaying: NowPlaying | null }
  | { type: 'onAir'; onAir: boolean; sessionId?: string }
  | { type: 'reaction'; reaction: Reaction }
  /** The room's visual scene. Applied at `at` plus each listener's playout delay (0: now). */
  | { type: 'scene'; scene: VisualScene; at: RoomTime }
  /** From the room server only: a request was made or changed. */
  | { type: 'request'; request: SongRequest }
  /** Listener to DJ: does your library have this? (text while typing, or a resolved song). */
  | { type: 'libraryQuery'; id: number; text?: string; song?: { title: string; artist: string; durationMs?: number } }
  | { type: 'libraryAnswer'; id: number; hits: LibraryHit[] }
  /** The sync lane: play this embed everywhere from cue.startAt, or (null) go back to the broadcast. */
  | { type: 'syncCue'; cue: SyncCue | null }
  /** Lyrics for a song (sent as a text stream, topic "lyrics", since they can be long). */
  | { type: 'lyrics'; doc: LyricDoc }
  /** Lyrics for the sync-lane video: each device times them by its own player, plus offsetMs. */
  | { type: 'syncLyrics'; id: string | null; offsetMs: number };

export const REACTIONS = ['🔥', '🙌', '❤️', '😂', '🕺', '💃', '🤯', '👏'];

const enc = new TextEncoder();
const dec = new TextDecoder();

export function encode(m: RoomMessage): Uint8Array<ArrayBuffer> {
  return enc.encode(JSON.stringify(m)) as Uint8Array<ArrayBuffer>;
}

export function decode(data: Uint8Array): RoomMessage | null {
  try {
    const m = JSON.parse(dec.decode(data)) as RoomMessage;
    return m && typeof m === 'object' && typeof m.type === 'string' ? m : null;
  } catch {
    return null;
  }
}

/** Roles from a participant's server-set metadata. */
export function rolesOf(metadata: string | undefined): Role[] {
  try {
    const m = JSON.parse(metadata ?? '{}') as { roles?: Role[] };
    return Array.isArray(m.roles) ? m.roles : [];
  } catch {
    return [];
  }
}

/**
 * Messages listeners act on: DJ-only messages from a DJ, reactions from anyone,
 * and scenes from anyone (acceptScene then checks the sender may set one).
 */
export function trusted(m: RoomMessage, senderRoles: Role[]): boolean {
  if (m.type === 'reaction') return REACTIONS.includes(m.reaction?.emoji);
  if (m.type === 'scene') return !!m.scene && typeof m.scene === 'object';
  if (m.type === 'libraryQuery') return typeof m.id === 'number';
  // Request updates come from the room server, never from a participant (see fromServer).
  if (m.type === 'request') return false;
  return senderRoles.includes('dj');
}

/** Messages sent by the room server itself (no participant): only request updates. */
export function fromServer(m: RoomMessage): boolean {
  return m.type === 'request' && !!m.request && typeof m.request.id === 'string';
}

/** Beat phase now, extrapolated from a frame `elapsedMs` later at its tempo. */
export function extrapolatePhase(frame: BeatFrame, elapsedMs: number): { beatPhase: number; barPhase: number } {
  if (frame.bpm <= 0) return { beatPhase: frame.beatPhase, barPhase: frame.barPhase };
  const beats = (elapsedMs / 60000) * frame.bpm;
  const beatPhase = (((frame.beatPhase + beats) % 1) + 1) % 1;
  const barPhase = (((frame.barPhase + beats / 4) % 1) + 1) % 1;
  return { beatPhase, barPhase };
}
