// IndexedDB: track records, analysis cache, linked folder handles, settings.
import { openDB, type IDBPDatabase } from 'idb';
import type { LinkedFolder, Track, TrackAnalysis } from './types';

let dbp: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  dbp ??= openDB('shmeejay', 1, {
    upgrade(d) {
      d.createObjectStore('tracks', { keyPath: 'id' });
      d.createObjectStore('analysis');
      d.createObjectStore('folders', { keyPath: 'id' });
      d.createObjectStore('settings');
    },
  });
  return dbp;
}

export async function loadTracks(): Promise<Track[]> {
  return (await db()).getAll('tracks');
}

export async function saveTrack(t: Track): Promise<void> {
  await (await db()).put('tracks', t);
}

export async function deleteTrack(id: string): Promise<void> {
  const d = await db();
  await d.delete('tracks', id);
  await d.delete('analysis', id);
}

export async function loadAnalysis(id: string): Promise<TrackAnalysis | undefined> {
  return (await db()).get('analysis', id);
}

export async function saveAnalysis(id: string, a: TrackAnalysis): Promise<void> {
  await (await db()).put('analysis', a, id);
}

export async function loadFolders(): Promise<LinkedFolder[]> {
  return (await db()).getAll('folders');
}

export async function saveFolder(f: LinkedFolder): Promise<void> {
  await (await db()).put('folders', f);
}

export async function loadSetting<T>(key: string): Promise<T | undefined> {
  return (await db()).get('settings', key);
}

export async function saveSetting<T>(key: string, value: T): Promise<void> {
  await (await db()).put('settings', value, key);
}
