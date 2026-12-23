import { parseBlob } from 'music-metadata';

export interface Tags {
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  isrc?: string;
  bpm?: number;
  key?: string;
  artwork?: Blob;
}

export async function readTags(file: Blob): Promise<Tags> {
  try {
    const m = await parseBlob(file, { skipCovers: false, duration: false });
    const pic = m.common.picture?.[0];
    return {
      title: m.common.title,
      artist: m.common.artist ?? m.common.albumartist,
      album: m.common.album,
      durationSec: m.format.duration,
      isrc: m.common.isrc?.[0],
      bpm: m.common.bpm,
      key: m.common.key,
      artwork: pic ? new Blob([new Uint8Array(pic.data)], { type: pic.format }) : undefined,
    };
  } catch {
    return {};
  }
}

export function titleFromFileName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[^.]+$/, '');
  const m = base.match(/^(.+?)\s+-\s+(.+)$/);
  return m ? { artist: m[1], title: m[2] } : { artist: '', title: base };
}
