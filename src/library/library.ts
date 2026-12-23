// Library actions: import, link folders, edit tracks.
import { getState, update, toast } from '../state/shmeejay-state';
import { HOT_CUE_COUNT, isAudioFileName, type LinkedFolder, type Track } from './types';
import { loadFolders, loadTracks, saveFolder, saveTrack, deleteTrack } from './db';
import { storeFile, walk, removeStoredFile, ensureFolderAccess } from './files';
import { readTags, titleFromFileName } from './tags';
import { sha256Hex } from './hash';

export async function initLibrary(): Promise<void> {
  const [tracks, folders] = await Promise.all([loadTracks(), loadFolders()]);
  update((s) => {
    for (const t of tracks) s.library.tracks[t.id] = t;
    s.library.folders = folders;
    s.library.revision++;
  });
  void navigator.storage?.persist?.();
}

function putTrack(t: Track) {
  update((s) => {
    s.library.tracks[t.id] = t;
    s.library.revision++;
  });
  void saveTrack(t);
}

async function newTrack(id: string, file: File, source: Track['source']): Promise<Track> {
  const tags = await readTags(file);
  const fallback = titleFromFileName(file.name);
  return {
    id,
    title: tags.title || fallback.title,
    artist: tags.artist || fallback.artist,
    album: tags.album,
    durationSec: tags.durationSec,
    isrc: tags.isrc,
    bpm: tags.bpm,
    key: tags.key,
    artwork: tags.artwork,
    fileName: file.name,
    fileSize: file.size,
    source,
    addedAt: Date.now(),
    isOwnTrack: false,
    hotCues: Array(HOT_CUE_COUNT).fill(null),
  };
}

/**
 * Add one file to the library, copying it into private storage. Returns the
 * track and the bytes already read, so a deck can decode without a second read.
 */
export async function importFile(file: File): Promise<{ track: Track; bytes: ArrayBuffer }> {
  const bytes = await file.arrayBuffer();
  const id = await sha256Hex(bytes);
  const existing = getState().library.tracks[id];
  if (existing) return { track: existing, bytes };
  const name = await storeFile(id, file, file.name);
  const track = await newTrack(id, file, { kind: 'opfs', name });
  putTrack(track);
  return { track, bytes };
}

export async function importFiles(files: File[]): Promise<Track[]> {
  const audio = files.filter((f) => isAudioFileName(f.name));
  if (audio.length === 0) {
    toast('No audio files found in that drop.');
    return [];
  }
  const out: Track[] = [];
  update((s) => {
    s.library.importing = { done: 0, total: audio.length };
  });
  for (const f of audio) {
    try {
      out.push((await importFile(f)).track);
    } catch (err) {
      toast(`Could not import ${f.name}: ${(err as Error).message}`);
    }
    update((s) => {
      if (s.library.importing) s.library.importing.done++;
    });
  }
  update((s) => {
    s.library.importing = null;
  });
  toast(`Imported ${out.length} track${out.length === 1 ? '' : 's'}.`);
  return out;
}

/** Link a music folder: tracks are read in place, not copied. */
export async function linkFolder(): Promise<void> {
  const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> })
    .showDirectoryPicker;
  if (!picker) {
    toast('This browser cannot link folders. Use Chrome or Edge, or import files instead.');
    return;
  }
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker({ mode: 'read', id: 'shmeejay-music' });
  } catch {
    return;
  }
  const folder: LinkedFolder = { id: await sha256Hex(`${handle.name}|${Date.now()}`, 16), name: handle.name, handle, addedAt: Date.now() };
  await saveFolder(folder);
  update((s) => {
    s.library.folders.push(folder);
  });
  await scanFolder(folder);
}

export async function scanFolder(folder: LinkedFolder): Promise<void> {
  if (!(await ensureFolderAccess(folder))) {
    toast(`No permission to read "${folder.name}".`);
    return;
  }
  const found: { path: string; handle: FileSystemFileHandle }[] = [];
  for await (const entry of walk(folder.handle)) if (isAudioFileName(entry.path)) found.push(entry);
  update((s) => {
    s.library.importing = { done: 0, total: found.length };
  });
  let added = 0;
  for (const { path, handle } of found) {
    const file = await handle.getFile();
    const id = await sha256Hex(`${folder.id}/${path}|${file.size}|${file.lastModified}`);
    if (!getState().library.tracks[id]) {
      putTrack(await newTrack(id, file, { kind: 'linked', folderId: folder.id, path }));
      added++;
    }
    update((s) => {
      if (s.library.importing) s.library.importing.done++;
    });
  }
  update((s) => {
    s.library.importing = null;
  });
  toast(`Linked "${folder.name}": ${added} new track${added === 1 ? '' : 's'}.`);
}

export function editTrack(id: string, patch: Partial<Track>): void {
  const t = getState().library.tracks[id];
  if (!t) return;
  putTrack({ ...t, ...patch });
}

export async function removeTrack(id: string): Promise<void> {
  const s = getState();
  const t = s.library.tracks[id];
  if (!t) return;
  if (s.decks[1].trackId === id || s.decks[2].trackId === id) {
    toast('Unload the track from the deck before removing it.');
    return;
  }
  update((st) => {
    delete st.library.tracks[id];
    st.library.revision++;
  });
  await deleteTrack(id);
  if (t.source.kind === 'opfs') await removeStoredFile(t.source.name);
}
