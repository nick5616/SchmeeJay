// Where track audio lives: the Origin Private File System for imported files,
// or a linked folder read in place through the File System Access API.
import type { LinkedFolder, Track } from './types';
import { getState } from '../state/shmeejay-state';

async function tracksDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('tracks', { create: true });
}

/** Copy a file into private storage. Returns the stored name. */
export async function storeFile(id: string, file: Blob, fileName: string): Promise<string> {
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')).toLowerCase() : '';
  const name = `${id}${ext}`;
  const dir = await tracksDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(file);
  await w.close();
  return name;
}

export async function removeStoredFile(name: string): Promise<void> {
  const dir = await tracksDir();
  await dir.removeEntry(name).catch(() => {});
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
};

/** Make sure a linked folder can be read; asks the user if needed (needs a click). */
export async function ensureFolderAccess(folder: LinkedFolder): Promise<boolean> {
  const h = folder.handle as PermissionHandle;
  if (!h.queryPermission) return true;
  if ((await h.queryPermission({ mode: 'read' })) === 'granted') return true;
  try {
    return (await h.requestPermission!({ mode: 'read' })) === 'granted';
  } catch {
    return false;
  }
}

export async function trackFile(track: Track): Promise<File> {
  if (track.source.kind === 'opfs') {
    const dir = await tracksDir();
    return (await dir.getFileHandle(track.source.name)).getFile();
  }
  const { folderId, path } = track.source;
  const folder = getState().library.folders.find((f) => f.id === folderId);
  if (!folder) throw new Error('The linked folder for this track is gone.');
  if (!(await ensureFolderAccess(folder))) {
    throw new Error(`ShmeeJay needs permission to read "${folder.name}" again. Open the library and click Reconnect.`);
  }
  const parts = path.split('/');
  let dir = folder.handle;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}

/** All files under a directory, with paths relative to it. */
export async function* walk(dir: FileSystemDirectoryHandle, prefix = ''): AsyncGenerator<{ path: string; handle: FileSystemFileHandle }> {
  const entries = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
  for await (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'file') yield { path, handle: entry as FileSystemFileHandle };
    else yield* walk(entry as FileSystemDirectoryHandle, path);
  }
}

/** Files from a drop, expanding dropped folders. */
export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const items = Array.from(dt.items);
  const handles = await Promise.all(
    items.map((it) => {
      const get = (it as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> })
        .getAsFileSystemHandle;
      return get ? get.call(it).catch(() => null) : Promise.resolve(null);
    }),
  );
  if (handles.some((h) => h)) {
    for (const h of handles) {
      if (!h) continue;
      if (h.kind === 'file') out.push(await (h as FileSystemFileHandle).getFile());
      else for await (const f of walk(h as FileSystemDirectoryHandle)) out.push(await f.handle.getFile());
    }
    return out;
  }
  return Array.from(dt.files);
}
