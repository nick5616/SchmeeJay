// The DJ's request queue (a drawer in Deck mode) and the sync-lane window.
import { useEffect, useRef, useState } from 'react';
import { useStore, update } from '../state/shmeejay-state';
import { DECLINE_REASONS, type SongRequest } from '../room/protocol';
import { CHIP_LABELS, duration } from '../requests/links';
import { attachSyncHost, backToDecks, libraryTrackFor, loadToDeck, playNow, setStatus, sortedQueue, syncMedia } from '../requests/dj-requests';
import { roomClock } from '../room/dj-room';

const STATUS_TEXT: Record<SongRequest['status'], string> = {
  open: 'Open',
  upNext: 'Up next',
  played: 'Played',
  declined: 'Declined',
  saved: 'Saved for later',
};

function RequestCard({ q }: { q: SongRequest }) {
  const inLibrary = useStore((s) => !!libraryTrackFor(s, q));
  const allowYouTube = useStore((s) => s.room.settings?.allowYouTube ?? true);
  const [declining, setDeclining] = useState(false);
  const media = syncMedia(q, allowYouTube);
  const chips = [...new Set([...(inLibrary ? ['deck'] : []), ...q.playableVia.filter((c) => c !== 'deck' || inLibrary)])];
  const shown = chips.length > 1 ? chips.filter((c) => c !== 'none') : chips;
  const active = q.status === 'open' || q.status === 'upNext' || q.status === 'saved';
  return (
    <li className={`rq-card rq-${q.status}`} data-request={q.id}>
      <div className="rq-top">
        {q.song?.artUrl ? <img className="rq-art" src={q.song.artUrl} alt="" /> : <div className="rq-art rq-noart">♪</div>}
        <div className="rq-what">
          {q.song ? (
            <>
              <div className="rq-title">{q.song.title}</div>
              <div className="rq-artist">
                {q.song.artist}
                {q.song.durationMs ? ` · ${duration(q.song.durationMs)}` : ''}
                {q.song.isOwnTrack ? ' · original' : ''}
              </div>
            </>
          ) : (
            <div className="rq-title rq-text">“{q.input}”</div>
          )}
          <div className="rq-chips">
            {shown.map((c) => (
              <span key={c} className={`rq-chip rq-chip-${c}`}>
                {CHIP_LABELS[c]}
              </span>
            ))}
          </div>
        </div>
        <div className="rq-votes" title="Upvotes">
          ▲ {q.upvotes.length}
        </div>
      </div>
      <div className="rq-meta">
        <strong>{q.fromName}</strong>
        {q.when === 'next' && <span className="rq-next">wants it next</span>}
        {q.dedicateTo && <span>for {q.dedicateTo}</span>}
        <span className="rq-status">{STATUS_TEXT[q.status]}</span>
      </div>
      {q.note && <div className="rq-note">{q.note}</div>}
      {q.status === 'declined' && q.declineReason && <div className="rq-reason">{q.declineReason}</div>}
      {active && !declining && (
        <div className="rq-actions">
          {q.status !== 'upNext' && <button onClick={() => void setStatus(q, 'upNext')}>Up next</button>}
          {inLibrary && (
            <>
              <button onClick={() => void loadToDeck(q, 1)}>Load ▸ 1</button>
              <button onClick={() => void loadToDeck(q, 2)}>Load ▸ 2</button>
            </>
          )}
          {media && (
            <button className="rq-playnow" onClick={() => playNow(q)} title="Every device plays it in the official player, 3 seconds from now">
              Play now
            </button>
          )}
          <button onClick={() => setDeclining(true)}>Decline</button>
          {q.status !== 'saved' && <button onClick={() => void setStatus(q, 'saved')}>Save for later</button>}
        </div>
      )}
      {declining && (
        <div className="rq-actions rq-decline">
          {DECLINE_REASONS.map((r) => (
            <button key={r} onClick={() => void setStatus(q, 'declined', r).then(() => setDeclining(false))}>
              {r}
            </button>
          ))}
          <button onClick={() => void setStatus(q, 'declined').then(() => setDeclining(false))}>No reason</button>
          <button onClick={() => setDeclining(false)}>Cancel</button>
        </div>
      )}
    </li>
  );
}

export function RequestsDrawer() {
  const open = useStore((s) => s.room.requestsOpen);
  const roomOpen = useStore((s) => s.room.status === 'open');
  const requests = useStore((s) => s.room.requests);
  const sort = useStore((s) => s.room.requestSort);
  const [showDone, setShowDone] = useState(false);
  if (!open || !roomOpen) return null;
  const list = sortedQueue(requests, sort).filter((q) => showDone || q.status === 'open' || q.status === 'upNext' || q.status === 'saved');
  return (
    <aside className="settings requests-drawer">
      <div className="settings-head">
        <strong>Requests</strong>
        <div className="rq-sort">
          <button className={sort === 'votes' ? 'on' : ''} onClick={() => update((s) => void (s.room.requestSort = 'votes'))}>
            Upvotes
          </button>
          <button className={sort === 'time' ? 'on' : ''} onClick={() => update((s) => void (s.room.requestSort = 'time'))}>
            Time
          </button>
          <label title="Show played and declined requests">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Done
          </label>
        </div>
        <button className="close" onClick={() => update((s) => void (s.room.requestsOpen = false))}>
          ✕
        </button>
      </div>
      {list.length === 0 ? (
        <div className="rp-sub">
          {requests.length ? 'Nothing open. Tick Done to see played and declined requests.' : 'No requests yet. Listeners send them from the room page.'}
        </div>
      ) : (
        <ul className="rq-list">
          {list.map((q) => (
            <RequestCard key={q.id} q={q} />
          ))}
        </ul>
      )}
    </aside>
  );
}

/** The sync-lane player on the DJ's screen, with Back to decks. */
export function SyncWindow() {
  const host = useRef<HTMLDivElement>(null);
  const cue = useStore((s) => s.room.sync);
  const [, tick] = useState(0);
  useEffect(() => {
    attachSyncHost(host.current);
    return () => attachSyncHost(null);
  }, []);
  useEffect(() => {
    if (!cue) return;
    const t = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(t);
  }, [cue]);
  const wait = cue ? cue.startAt - (roomClock()?.now() ?? 0) : 0;
  return (
    <div className={`sync-window ${cue ? 'on' : ''}`}>
      <div className="sync-head">
        <span>
          {cue?.kind === 'soundcloud' ? 'SoundCloud' : 'YouTube'} · {cue?.title}
        </span>
        <button onClick={backToDecks}>Back to decks</button>
        <span className="sync-status">{wait > 0 ? `Starts everywhere in ${Math.ceil(wait / 1000)}…` : 'Playing on every device · your decks are in the headphones only'}</span>
      </div>
      <div className="sync-player" ref={host} />
    </div>
  );
}

export function RequestsButton() {
  const roomOpen = useStore((s) => s.room.status === 'open');
  const open = useStore((s) => s.room.requestsOpen);
  const count = useStore((s) => s.room.requests.filter((q) => q.status === 'open').length);
  if (!roomOpen) return null;
  return (
    <button
      className={`rb-btn ${open ? 'on' : ''}`}
      title="Song requests"
      onClick={() =>
        update((s) => {
          s.room.requestsOpen = !s.room.requestsOpen;
          if (s.room.requestsOpen) {
            s.room.panelOpen = false;
            s.visuals.panelOpen = false;
            s.lyrics.panelOpen = false;
          }
        })
      }
    >
      Requests{count > 0 && <span className="rb-badge">{count}</span>}
    </button>
  );
}
