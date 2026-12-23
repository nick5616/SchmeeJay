import type { TrackAnalysis } from '../analysis/analyze';

export interface HotCue {
  sec: number;
}

/** A memory cue; with endSec it's a memory loop. */
export interface MemoryCue {
  sec: number;
  endSec?: number;
}

export const MEMORY_CUE_LIMIT = 10;

/** Where a track's audio file lives. */
export type TrackSource =
  /** Copied into the Origin Private File System under this file name. */
  | { kind: 'opfs'; name: string }
  /** Read in place from a linked folder. */
  | { kind: 'linked'; folderId: string; path: string };

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  /** International Standard Recording Code, from the tags; matches requests exactly. */
  isrc?: string;
  bpm?: number;
  key?: string;
  fileName: string;
  fileSize: number;
  source: TrackSource;
  addedAt: number;
  /** Your own music. Drives the licensing rules for rooms (see the spec). */
  isOwnTrack: boolean;
  /** Hot cues A-H belong to the track, so they follow it to either deck. */
  hotCues: (HotCue | null)[];
  /** Memory cues and loops (rekordbox's MEMORY), called with CUE/LOOP CALL ◀ ▶. */
  memoryCues?: MemoryCue[];
  cuePointSec?: number;
  /** Artwork as a Blob, stored with the track. */
  artwork?: Blob;
  /** LRC lyrics the DJ attached; wins over any lookup. */
  lyricsLrc?: string;
  /** Instrumental for Sing Together. */
  instrumental?: { kind: 'opfs'; name: string };
}

export interface LinkedFolder {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandle;
  addedAt: number;
}

export type { TrackAnalysis };

export const HOT_CUE_COUNT = 8;
export const HOT_CUE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export const HOT_CUE_COLORS = ['#3ad16a', '#e8453c', '#2da7ff', '#f5c518', '#b05cff', '#ff8a2a', '#33e0d0', '#ff5ca8'];

/** Formats the browser decodes, plus AIFF (parsed in ShmeeJay). */
export const NATIVE_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.mp4', '.wav', '.flac', '.ogg', '.oga', '.opus', '.webm', '.aif', '.aiff', '.aifc'];
/** Formats that go through the ffmpeg.wasm decoder (loaded on first use). */
export const FFMPEG_EXTENSIONS = ['.wma', '.alac', '.caf', '.ape', '.wv', '.ac3', '.eac3', '.dts', '.mka', '.mp2', '.tta', '.amr', '.au', '.dsf', '.dff', '.w64'];
export const AUDIO_EXTENSIONS = [...NATIVE_EXTENSIONS, ...FFMPEG_EXTENSIONS];

export function isAudioFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
