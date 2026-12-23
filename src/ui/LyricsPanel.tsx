// The DJ's Lyrics panel: what each source has (your LRC, LRCLIB, plain only,
// none), offsets, the live inputs' typed titles and start, how lyrics show in
// the room, and the lines of one source, where clicking the line being sung
// re-syncs it.
import { useEffect, useRef, useState } from 'react';
import { update, useStore, type LyricSlot, type LyricSlotId } from '../state/shmeejay-state';
import { focusSlot, lineIsNow, loadSlot, lyricDoc, lyricPosition, nudge, setOffset, startLive } from '../lyrics/dj-lyrics';
import { lineAt } from '../lyrics/lrc';
import { setLyricsPlacement, setOverlay } from '../visuals/dj-visuals';
import { updateRoomSettings } from '../room/dj-room';
import { LYRIC_POSITIONS, lyricsLook } from '../visuals/scene';

const NAMES: Record<LyricSlotId, string> = { deck1: 'Deck 1', deck2: 'Deck 2', live1: 'Live 1', live2: 'Live 2', video: 'Video' };

function statusText(slot: LyricSlot): string {
  switch (slot.status) {
    case 'loading':
      return 'Looking…';
    case 'synced':
      return slot.source === 'own' ? 'Your LRC · synced' : 'Synced · LRCLIB';
    case 'plain':
      return 'Plain only, not shown';
    case 'missing':
      return 'No lyrics found';
    case 'noroom':
      return 'Open a room to look them up';
    case 'error':
      return slot.error || 'Lookup failed';
    default:
      return '';
  }
}

function fmtOffset(ms: number): string {
  const s = ms / 1000;
  return `${s > 0 ? '+' : ''}${s.toFixed(1)} s`;
}

function LiveTitle({ n }: { n: 1 | 2 }) {
  const title = useStore((s) => s.mixer.live[n].title);
  const [text, setText] = useState(title);
  useEffect(() => setText(title), [title]);
  const commit = () => update((s) => void (s.mixer.live[n].title = text.trim().slice(0, 120)));
  return (
    <input
      className="ly-live-title"
      value={text}
      placeholder="Artist - Title"
      aria-label={`What's playing on live input ${n}`}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}

function SourceRow({ id, focused }: { id: LyricSlotId; focused: boolean }) {
  const slot = useStore((s) => s.lyrics.slots[id]);
  const live = id === 'live1' ? 1 : id === 'live2' ? 2 : null;
  const offsets = slot.status === 'synced';
  return (
    <div className={`ly-source ${focused ? 'on' : ''}`} onClick={() => update((s) => void (s.lyrics.focus = id))}>
      <div className="ly-source-head">
        <span className="ly-name">{NAMES[id]}</span>
        {live ? <LiveTitle n={live} /> : <span className="ly-song">{slot.title ? `${slot.title}${slot.artist ? ` – ${slot.artist}` : ''}` : 'Nothing loaded'}</span>}
      </div>
      <div className="ly-source-row">
        <span className={`ly-status ${slot.status}`}>{statusText(slot)}</span>
        {(slot.status === 'noroom' || slot.status === 'error' || slot.status === 'missing') && slot.key && (
          <button onClick={() => void loadSlot(id, true)}>Find again</button>
        )}
        {live && slot.status === 'synced' && (
          <button title="The song starts now (lyrics count from here)" onClick={() => startLive(id as 'live1' | 'live2')}>
            {slot.startedAt == null ? '▶ Starts now' : '↺ Restart'}
          </button>
        )}
        {offsets && (
          <span className="ly-offset" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => nudge(id, -500)} aria-label="Lyrics 0.5 s earlier">«</button>
            <button onClick={() => nudge(id, -100)} aria-label="Lyrics 0.1 s earlier">‹</button>
            <button className="ly-offset-val" title="Offset (click to reset)" onClick={() => setOffset(id, 0)}>
              {fmtOffset(slot.offsetMs)}
            </button>
            <button onClick={() => nudge(id, 100)} aria-label="Lyrics 0.1 s later">›</button>
            <button onClick={() => nudge(id, 500)} aria-label="Lyrics 0.5 s later">»</button>
          </span>
        )}
      </div>
    </div>
  );
}

/** The focused source's lines; the one being sung is lit, and clicking a line re-syncs to it. */
function Lines({ id }: { id: LyricSlotId }) {
  const slot = useStore((s) => s.lyrics.slots[id]);
  const doc = lyricDoc(slot.docId);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let raf = 0;
    let lit = -2;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = list.current;
      const pos = lyricPosition(id);
      if (!el || !doc?.synced) return;
      const i = pos === null ? -1 : lineAt(doc.lines, pos);
      if (i === lit) return;
      el.children[lit]?.classList.remove('now');
      lit = i;
      const li = el.children[i] as HTMLElement | undefined;
      li?.classList.add('now');
      li?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [id, doc]);
  if (!doc) return null;
  return (
    <>
      <div className="vp-sub">
        {doc.synced ? 'Click the line being sung right now to re-sync.' : 'These lyrics have no timing, so the room doesn’t see them.'}
      </div>
      <ol className="ly-lines" ref={list}>
        {doc.lines.map((l, i) => (
          <li key={i}>
            <button disabled={!doc.synced} onClick={() => lineIsNow(id, l.t)}>
              {doc.synced && <span className="ly-t">{`${Math.floor(l.t / 60000)}:${String(Math.floor(l.t / 1000) % 60).padStart(2, '0')}`}</span>}
              {l.text || '♪'}
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}

export function LyricsPanel() {
  const open = useStore((s) => s.lyrics.panelOpen);
  const scene = useStore((s) => s.visuals.scene);
  const room = useStore((s) => s.room);
  const slots = useStore((s) => s.lyrics.slots);
  const live1On = useStore((s) => s.mixer.live[1].source.kind !== 'none');
  const live2On = useStore((s) => s.mixer.live[2].source.kind !== 'none');
  const focus = useStore((s) => focusSlot(s));
  if (!open) return null;
  const look = lyricsLook(scene);
  const rows = (['deck1', 'deck2', 'live1', 'live2', 'video'] as LyricSlotId[]).filter((id) =>
    id === 'live1' ? live1On || !!slots.live1.key : id === 'live2' ? live2On || !!slots.live2.key : id === 'video' ? !!room.sync : true,
  );
  const setShown = (on: boolean) => {
    setOverlay('lyrics', on);
    if (room.status === 'open' && room.settings) void updateRoomSettings({ ...room.settings, lyricsOnByDefault: on });
  };
  return (
    <div className="settings lyrics-panel">
      <div className="settings-head">
        <strong>Lyrics</strong>
        <button className="close" onClick={() => update((s) => void (s.lyrics.panelOpen = false))}>
          ✕
        </button>
      </div>
      <div className="ly-room">
        <label className="check" title="Listeners can still hide them, move them, or change their size for themselves">
          <input type="checkbox" checked={look.show} onChange={(e) => setShown(e.target.checked)} />
          Show lyrics to the room
        </label>
        <label className="check">
          Size
          <input type="range" min={0.6} max={1.6} step={0.05} value={look.size} onChange={(e) => setLyricsPlacement({ size: Number(e.target.value) })} />
        </label>
      </div>
      <div className="vp-row ly-pos">
        {LYRIC_POSITIONS.map((p) => (
          <button key={p} className={`rb-btn ${look.pos === p ? 'on' : ''}`} onClick={() => setLyricsPlacement({ pos: p })}>
            {p[0].toUpperCase() + p.slice(1)}
          </button>
        ))}
        <span className="vp-sub">Shown on the visuals, timed to what each listener hears.</span>
      </div>
      <div className="ly-sources">
        {rows.map((id) => (
          <SourceRow key={id} id={id} focused={focus === id} />
        ))}
      </div>
      {focus && <Lines id={focus} />}
    </div>
  );
}

export function LyricsButton() {
  const open = useStore((s) => s.lyrics.panelOpen);
  return (
    <button
      className={`rb-btn ${open ? 'on' : ''}`}
      title="Lyrics for what's playing"
      onClick={() =>
        update((s) => {
          s.lyrics.panelOpen = !s.lyrics.panelOpen;
          if (s.lyrics.panelOpen) {
            s.room.panelOpen = false;
            s.room.requestsOpen = false;
            s.visuals.panelOpen = false;
          }
        })
      }
    >
      Lyrics
    </button>
  );
}
