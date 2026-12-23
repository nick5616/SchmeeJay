// The listener page: open the room link, type a name, tap Listen. Shows what's
// playing, a beat pulse timed to what this device hears, who's here, and
// reactions.
import { useEffect, useRef, useState } from 'react';
import { REACTIONS, extrapolatePhase } from '../room/protocol';
import {
  attachSyncHost, changeLook, choosePreset, followRoom, heardFrame, heardLyrics, join, listenerAnalyser, listenerLyricsLook, listenerSource, loadRoom,
  react, setForEveryone, setLyricsLook, setPrefs, setRequestsOpen, setVolume, useListener,
} from '../room/listener-room';
import { LyricsLayer } from '../lyrics/LyricsLayer';
import { RequestsSheet } from './RequestsSheet';
import { LYRIC_POSITIONS, PALETTES, PALETTE_NAMES, PRESETS, canSetForEveryone, effectiveScene, isFollowing, lyricsLook, overlayVisible } from '../visuals/scene';
import { VisualsCanvas } from '../visuals/VisualsCanvas';
import type { VisualsHandle } from '../visuals/loop';

function JoinCard() {
  const room = useListener((s) => s.room);
  const error = useListener((s) => s.error);
  const phase = useListener((s) => s.phase);
  const [name, setName] = useState(useListener.getState().name);
  const [passcode, setPasscode] = useState('');
  return (
    <form
      className="ls-card ls-join"
      onSubmit={(e) => {
        e.preventDefault();
        void join(name, passcode);
      }}
    >
      <h1>{room?.name}</h1>
      <p className="ls-muted">{room?.live ? 'Live now.' : 'Not live yet. You can wait in the lobby.'}</p>
      <label>
        Your name
        <input autoFocus value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Display name" />
      </label>
      {room?.needsPasscode && (
        <label>
          Passcode
          <input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} />
        </label>
      )}
      {error && <div className="ls-error">{error}</div>}
      <button className="ls-listen" disabled={!name.trim() || phase === 'connecting'}>
        {phase === 'connecting' ? 'Joining…' : 'Listen'}
      </button>
    </form>
  );
}

/** A ring that pulses on each beat this listener hears, plus the band energies. */
function BeatPulse() {
  const ring = useRef<HTMLDivElement>(null);
  const bars = useRef<HTMLDivElement>(null);
  const bpm = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let spectrum: Uint8Array<ArrayBuffer> | null = null;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const heard = heardFrame();
      const el = ring.current;
      if (!el) return;
      if (!heard || heard.frame.bpm <= 0) {
        el.style.transform = 'scale(1)';
        el.style.opacity = '0.35';
        if (bpm.current) bpm.current.textContent = '';
      } else {
        const { beatPhase, barPhase } = extrapolatePhase(heard.frame, heard.sinceMs);
        const kick = (1 - beatPhase) ** 4;
        const downbeat = barPhase < 0.25 ? 1 : 0.6;
        el.style.transform = `scale(${1 + 0.22 * kick * downbeat})`;
        el.style.opacity = String(0.45 + 0.55 * kick);
        if (bpm.current) bpm.current.textContent = `${heard.frame.bpm.toFixed(1)} BPM`;
      }
      // Local energy from the audio this device plays: always in sync with what it hears.
      const a = listenerAnalyser();
      if (a && bars.current) {
        spectrum ??= new Uint8Array(a.frequencyBinCount);
        a.getByteFrequencyData(spectrum);
        const edges = [0, 8, 64, 400];
        for (let b = 0; b < 3; b++) {
          let sum = 0;
          for (let i = edges[b]; i < edges[b + 1]; i++) sum += spectrum[i];
          const v = sum / (edges[b + 1] - edges[b]) / 255;
          (bars.current.children[b] as HTMLElement).style.transform = `scaleY(${0.05 + v})`;
        }
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="ls-pulse">
      <div className="ls-ring" ref={ring} />
      <div className="ls-bands" ref={bars}>
        <span className="low" />
        <span className="mid" />
        <span className="high" />
      </div>
      <span className="ls-bpm" ref={bpm} />
    </div>
  );
}

function useShown() {
  const room = useListener((s) => s.roomScene);
  const look = useListener((s) => s.look);
  return effectiveScene(room, look);
}

function NowPlayingCard() {
  const np = useListener((s) => s.nowPlaying);
  const onAir = useListener((s) => s.onAir);
  const hearing = useListener((s) => s.hearing);
  const sync = useListener((s) => s.sync);
  const request = useListener((s) => (s.nowPlaying?.requestId ? s.requests.find((q) => q.id === s.nowPlaying!.requestId) : undefined));
  const shown = useShown();
  if ((!onAir || !hearing) && !sync) {
    return (
      <div className="ls-card ls-lobby">
        <div className="ls-lobby-title">{onAir ? 'Tuning in…' : 'Waiting for the DJ to go ON AIR'}</div>
        <div className="ls-muted">Keep this page open. The music starts here when the DJ goes live.</div>
      </div>
    );
  }
  const song = np?.song;
  if (!overlayVisible(shown, 'trackCard')) return null;
  return (
    <div className="ls-card ls-now">
      <div className="ls-art" style={song?.artUrl ? { backgroundImage: `url(${song.artUrl})` } : undefined} />
      <div className="ls-now-text">
        <div className="ls-label">Now playing</div>
        <div className="ls-title">{song?.title ?? 'Live mix'}</div>
        <div className="ls-artist">{song?.artist || ' '}</div>
        {song?.isOwnTrack && <span className="ls-own">Original by the DJ</span>}
        {request && (
          <div className="ls-requested">
            Requested by {request.fromName}
            {request.dedicateTo ? ` · for ${request.dedicateTo}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}

function Reactions() {
  const reactions = useListener((s) => s.reactions);
  const shown = useShown();
  return (
    <>
      <div className="ls-floating" aria-hidden hidden={!overlayVisible(shown, 'reactions')}>
        {reactions.map((r) => (
          <span key={r.id} className="ls-float" style={{ left: `${8 + ((r.id * 37) % 84)}%` }}>
            {r.emoji}
          </span>
        ))}
      </div>
      <div className="ls-react">
        {REACTIONS.map((e) => (
          <button key={e} onClick={() => react(e)} aria-label={`React ${e}`}>
            {e}
          </button>
        ))}
      </div>
    </>
  );
}

function RequestsChip() {
  const open = useListener((s) => s.requestsOpen);
  const count = useListener((s) => s.requests.filter((q) => q.status === 'open' || q.status === 'upNext').length);
  return (
    <button className={`ls-chip ${open ? 'on' : ''}`} onClick={() => setRequestsOpen(!open)}>
      🎵 Requests{count ? ` · ${count}` : ''}
    </button>
  );
}

/** The sync-lane player: the official embed, framed by the visuals and never covered. */
function SyncStage() {
  const host = useRef<HTMLDivElement>(null);
  const sync = useListener((s) => s.sync);
  useEffect(() => {
    attachSyncHost(host.current);
    return () => attachSyncHost(null);
  }, []);
  return (
    <div className={`ls-sync ${sync ? 'on' : ''}`} onClick={(e) => e.stopPropagation()}>
      <div className="ls-sync-player" ref={host} />
    </div>
  );
}

function Status({ onVisuals }: { onVisuals: () => void }) {
  const playout = useListener((s) => s.playoutMs);
  const synced = useListener((s) => s.clockSynced);
  const rtt = useListener((s) => s.clockRttMs);
  const hearing = useListener((s) => s.hearing);
  const volume = useListener((s) => s.volume);
  return (
    <div className="ls-status">
      <RequestsChip />
      <button className="ls-chip" onClick={onVisuals}>
        🎨 Visuals
      </button>
      <button className="ls-chip" onClick={() => useListener.setState({ immersive: true })} title="Hide everything but the visuals">
        ⛶
      </button>
      <label className="ls-volume">
        🔊
        <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
      </label>
      <span>
        {hearing ? `About ${(playout / 1000).toFixed(2)} s behind the DJ` : ''}
        {synced ? ` · clock ±${Math.max(1, rtt / 2).toFixed(0)} ms` : ' · syncing clock…'}
      </span>
    </div>
  );
}

function VisualsSheet({ onClose }: { onClose: () => void }) {
  const look = useListener((s) => s.look);
  const room = useListener((s) => s.roomScene);
  const prefs = useListener((s) => s.prefs);
  const roles = useListener((s) => s.roles);
  const shown = effectiveScene(room, look);
  const lyrics = lyricsLook(room, look);
  const following = isFollowing(look);
  const mayPush = canSetForEveryone(room, roles);
  return (
    <div className="ls-sheet" role="dialog" aria-label="Visuals">
      <div className="ls-sheet-head">
        <strong>Visuals</strong>
        <button className="ls-x" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="ls-follow">
        {following ? <span>Following the room's visuals.</span> : <span>Your own look. Only you see it.</span>}
        {!following && (
          <button className="ls-chip" onClick={followRoom}>
            Follow room
          </button>
        )}
      </div>
      <div className="ls-presets">
        {PRESETS.map((p) => (
          <button key={p.name} className={`ls-chip ${shown.name === p.name ? 'on' : ''}`} onClick={() => choosePreset(p.name)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="ls-palettes">
        {PALETTE_NAMES.map((n) => (
          <button
            key={n}
            className={`ls-swatch ${shown.palette === n ? 'on' : ''}`}
            title={PALETTES[n].label}
            aria-label={`Palette ${PALETTES[n].label}`}
            style={{ background: `linear-gradient(90deg, ${PALETTES[n].colors.slice(1).join(', ')})` }}
            onClick={() => changeLook((l) => ({ ...l, palette: n }))}
          />
        ))}
      </div>
      <label className="ls-range">
        Intensity
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={shown.intensity}
          onChange={(e) => changeLook((l) => ({ ...l, intensity: Number(e.target.value) }))}
        />
      </label>
      <div className="ls-toggles">
        <label>
          <input type="checkbox" checked={overlayVisible(shown, 'trackCard')} onChange={(e) => changeLook((l) => ({ ...l, hideCard: !e.target.checked }))} />
          Track card
        </label>
        <label>
          <input type="checkbox" checked={overlayVisible(shown, 'reactions')} onChange={(e) => changeLook((l) => ({ ...l, hideReactions: !e.target.checked }))} />
          Reactions
        </label>
        <label>
          <input type="checkbox" checked={lyrics.show} onChange={(e) => setLyricsLook({ show: e.target.checked })} />
          Lyrics
        </label>
        {look.scene && (
          <label>
            <input type="checkbox" checked={look.scene.auto} onChange={(e) => changeLook((l) => ({ ...l, scene: { ...l.scene!, auto: e.target.checked } }))} />
            Auto (new scene each phrase)
          </label>
        )}
        <label>
          <input type="checkbox" checked={prefs.batterySaver} onChange={(e) => setPrefs({ batterySaver: e.target.checked })} />
          Battery saver
        </label>
        <label title="Keeps flashing to three times a second or less">
          <input
            type="checkbox"
            checked={prefs.flashLimiter}
            onChange={(e) => {
              if (!e.target.checked && !confirm('Turn off the flash limiter? Visuals may then flash quickly, which can trigger seizures in people with photosensitive epilepsy.')) return;
              setPrefs({ flashLimiter: e.target.checked });
            }}
          />
          Flash limiter
        </label>
      </div>
      {lyrics.show && (
        <div className="ls-lyrics-look">
          {LYRIC_POSITIONS.map((p) => (
            <button key={p} className={`ls-chip ${lyrics.pos === p ? 'on' : ''}`} onClick={() => setLyricsLook({ pos: p })}>
              {p === 'top' ? 'Lyrics top' : p === 'middle' ? 'Middle' : 'Bottom'}
            </button>
          ))}
          <label className="ls-range">
            Lyrics size
            <input type="range" min={0.6} max={1.8} step={0.05} value={lyrics.size} onChange={(e) => setLyricsLook({ size: Number(e.target.value) })} />
          </label>
        </div>
      )}
      {mayPush ? (
        <button className="ls-listen ls-everyone" onClick={setForEveryone}>
          Show this to everyone
        </button>
      ) : (
        room.locked && <div className="ls-muted ls-small">The DJ locked the room visuals.</div>
      )}
    </div>
  );
}

function People() {
  const people = useListener((s) => s.people);
  return (
    <details className="ls-people">
      <summary>👥 {people.length} here</summary>
      <ul>
        {people.map((p) => (
          <li key={p.identity}>
            {p.name}
            {p.dj && <span className="ls-dj">DJ</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Dev builds expose the renderer for tests. */
const onHandle = (h: VisualsHandle | null) => {
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__listenerVisuals = h;
};

export function ListenerApp() {
  const phase = useListener((s) => s.phase);
  const room = useListener((s) => s.room);
  const onAir = useListener((s) => s.onAir);
  const error = useListener((s) => s.error);
  const prefs = useListener((s) => s.prefs);
  const immersive = useListener((s) => s.immersive);
  const requestsOpen = useListener((s) => s.requestsOpen);
  const syncing = useListener((s) => !!s.sync);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    void loadRoom();
  }, []);
  return (
    <div className={`ls-app ${immersive ? 'immersive' : ''} ${syncing ? 'syncing' : ''}`} onClick={() => immersive && useListener.setState({ immersive: false })}>
      {phase === 'in' && (
        <VisualsCanvas
          source={listenerSource}
          flashLimiter={prefs.flashLimiter}
          batterySaver={prefs.batterySaver}
          className="ls-visuals"
          fallback={<BeatPulse />}
          onHandle={onHandle}
        />
      )}
      <header className="ls-head">
        <span className="ls-logo">
          Shmee<span>Jay</span>
        </span>
        {room && <span className="ls-room">{room.name}</span>}
        <span className="ls-badge">Private room</span>
        {phase === 'in' && <span className={`ls-onair ${onAir ? 'on' : ''}`}>{onAir ? 'ON AIR' : 'LOBBY'}</span>}
        <div className="ls-spacer" />
        {phase === 'in' && <People />}
      </header>
      <main className="ls-main">
        {phase === 'loading' && <div className="ls-muted">Opening the room…</div>}
        {phase === 'notfound' && (
          <div className="ls-card">
            <h1>No room here</h1>
            <p className="ls-muted">This link is wrong or was replaced. Ask the DJ for the current link.</p>
          </div>
        )}
        {phase === 'error' && (
          <div className="ls-card">
            <h1>Can't reach the room</h1>
            <p className="ls-muted">{error}</p>
            <button className="ls-listen" onClick={() => location.reload()}>
              Try again
            </button>
          </div>
        )}
        {(phase === 'join' || phase === 'connecting') && <JoinCard />}
        {phase === 'in' && <SyncStage />}
        {phase === 'in' && <LyricsLayer shown={heardLyrics} look={listenerLyricsLook} className="ls-lyrics" />}
        {phase === 'in' && <NowPlayingCard />}
      </main>
      {phase === 'in' && (
        <footer className="ls-foot">
          <Reactions />
          <Status
            onVisuals={() => {
              setSheet(!sheet);
              setRequestsOpen(false);
            }}
          />
        </footer>
      )}
      {phase === 'in' && sheet && !requestsOpen && <VisualsSheet onClose={() => setSheet(false)} />}
      {phase === 'in' && requestsOpen && <RequestsSheet />}
    </div>
  );
}
