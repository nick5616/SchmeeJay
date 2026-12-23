// The Rekordbox-style library pop-up: hidden until BROWSE turns, closes after LOAD.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, update, visibleTracks, toast } from '../state/shmeejay-state';
import { importFiles, linkFolder, scanFolder, editTrack, removeTrack } from '../library/library';
import { storeFile, filesFromDrop } from '../library/files';
import { formatTime } from '../audio/beats';
import { dispatch } from '../controls/control-event';
import type { Track } from '../library/types';

function TrackDetails({ track }: { track: Track }) {
  const lrcInput = useRef<HTMLInputElement>(null);
  const instInput = useRef<HTMLInputElement>(null);
  return (
    <div className="lib-details">
      <label className="check">
        <input type="checkbox" checked={track.isOwnTrack} onChange={(e) => editTrack(track.id, { isOwnTrack: e.target.checked })} />
        My own track
      </label>
      <button onClick={() => lrcInput.current?.click()}>{track.lyricsLrc ? 'Replace LRC lyrics' : 'Attach LRC lyrics'}</button>
      <input
        ref={lrcInput}
        type="file"
        accept=".lrc,text/plain"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          editTrack(track.id, { lyricsLrc: await f.text() });
          toast('Lyrics attached.');
        }}
      />
      <button onClick={() => instInput.current?.click()}>{track.instrumental ? 'Replace instrumental' : 'Attach instrumental'}</button>
      <input
        ref={instInput}
        type="file"
        accept="audio/*,.aif,.aiff"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const name = await storeFile(`${track.id}-inst`, f, f.name);
          editTrack(track.id, { instrumental: { kind: 'opfs', name } });
          toast('Instrumental attached for Sing Together.');
        }}
      />
      <span className="lib-file" title={track.fileName}>
        {track.source.kind === 'linked' ? `Linked: ${track.source.path}` : track.fileName}
      </span>
      <button className="danger" onClick={() => removeTrack(track.id)}>
        Remove
      </button>
    </div>
  );
}

export function LibraryWindow() {
  const lib = useStore((s) => s.library);
  const analysis = useStore((s) => s.analysis);
  const tracks = useMemo(() => visibleTracks(lib), [lib]);
  const fileInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const selected = tracks[lib.selected];

  useEffect(() => {
    list.current?.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [lib.selected, lib.open]);

  useEffect(() => {
    if (!lib.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') update((s) => void (s.library.open = false));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lib.open]);

  if (!lib.open) return null;
  const select = (i: number) => update((s) => void (s.library.selected = i));
  const loadTo = (deck: 1 | 2, i: number) => {
    select(i);
    dispatch({ id: `deck${deck}.load`, type: 'press', source: 'mouse' });
    dispatch({ id: `deck${deck}.load`, type: 'release', source: 'mouse' });
  };

  return (
    <div
      className={`library ${over ? 'over' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setOver(false);
        await importFiles(await filesFromDrop(e.dataTransfer));
      }}
    >
      <div className="lib-head">
        <strong>Library</strong>
        <input
          className="lib-search"
          placeholder="Search title, artist, album"
          value={lib.query}
          onChange={(e) => update((s) => {
            s.library.query = e.target.value;
            s.library.selected = 0;
          })}
        />
        <button onClick={() => fileInput.current?.click()}>Import files</button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="audio/*,.aif,.aiff,.flac,.opus"
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void importFiles(files);
          }}
        />
        <button onClick={() => linkFolder()}>Link folder</button>
        {lib.folders.map((f) => (
          <button key={f.id} className="folder" title="Rescan (and reconnect) this folder" onClick={() => scanFolder(f)}>
            ↻ {f.name}
          </button>
        ))}
        {lib.importing && (
          <span className="lib-progress">
            Importing {lib.importing.done}/{lib.importing.total}
          </span>
        )}
        <button className="close" onClick={() => update((s) => void (s.library.open = false))} aria-label="Close library">
          ✕
        </button>
      </div>
      <div className="lib-table" ref={list}>
        <div className="row header">
          <span />
          <span>Title</span>
          <span>Artist</span>
          <span>BPM</span>
          <span>Time</span>
          <span>Key</span>
          <span>Load</span>
        </div>
        {tracks.length === 0 && (
          <div className="lib-empty">
            Drop audio files or a folder here, click Import files, or link a music folder.
            <br />
            MP3, AAC/M4A, WAV, FLAC, OGG/Opus, and AIFF.
          </div>
        )}
        {tracks.map((t, i) => {
          const a = analysis[t.id];
          return (
            <div
              key={t.id}
              className={`row ${i === lib.selected ? 'selected' : ''}`}
              onClick={() => select(i)}
              onDoubleClick={() => loadTo(1, i)}
            >
              <span className="own">{t.isOwnTrack ? '★' : ''}{t.lyricsLrc ? '♪' : ''}</span>
              <span className="title">{t.title}</span>
              <span>{t.artist}</span>
              <span>{t.bpm ? t.bpm.toFixed(1) : a === 'pending' ? '…' : ''}</span>
              <span>{t.durationSec ? formatTime(t.durationSec).slice(0, 5) : ''}</span>
              <span>{t.key ?? ''}</span>
              <span className="load-btns">
                <button onClick={(e) => (e.stopPropagation(), loadTo(1, i))}>1</button>
                <button onClick={(e) => (e.stopPropagation(), loadTo(2, i))}>2</button>
              </span>
            </div>
          );
        })}
      </div>
      {selected && <TrackDetails track={selected} />}
    </div>
  );
}
