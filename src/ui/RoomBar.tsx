import { useStore, update } from '../state/shmeejay-state';
import { connectMidi } from '../controls/midi';
import { Btn } from './parts/controls';
import { setOnAir } from '../room/dj-room';
import { RequestsButton } from './RequestsDrawer';
import { LyricsButton } from './LyricsPanel';

function lufsText(v: number) {
  return isFinite(v) ? v.toFixed(1) : '-∞';
}

/** Loudness meter of what the master sends (after the limiter). */
function MasterMeter() {
  const m = useStore((s) => s.ui.meter);
  const pct = isFinite(m.momentary) ? Math.max(0, Math.min(1, (m.momentary + 36) / 36)) : 0;
  const hot = m.momentary > -8;
  return (
    <div className="master-meter" title="Momentary loudness (LUFS), short-term loudness, and true peak of the master after the limiter">
      <span className="mm-label">MASTER</span>
      <div className="mm-bar">
        <div className={`mm-fill ${hot ? 'hot' : ''}`} style={{ width: `${pct * 100}%` }} />
        <div className="mm-target" style={{ left: `${((-14 + 36) / 36) * 100}%` }} />
      </div>
      <span className="mm-num">{lufsText(m.momentary)} LUFS</span>
      <span className="mm-sub">S {lufsText(m.shortTerm)} · TP {lufsText(m.peakDb)} dBTP</span>
      <span className={`mm-gr ${m.reductionDb > 0.1 ? 'on' : ''}`} title="Limiter gain reduction (ceiling -1 dBTP)">
        LIM {m.reductionDb > 0.1 ? `-${m.reductionDb.toFixed(1)}` : '0.0'} dB
      </span>
    </div>
  );
}

function RoomControls() {
  const room = useStore((s) => s.room);
  const listeners = room.participants.filter((p) => !p.roles.includes('host')).length;
  const toggle = () =>
    update((s) => {
      s.room.panelOpen = !s.room.panelOpen;
      if (s.room.panelOpen) {
        s.visuals.panelOpen = false;
        s.room.requestsOpen = false;
        s.lyrics.panelOpen = false;
      }
    });
  if (room.status !== 'open') {
    return (
      <button className={`rb-btn ${room.panelOpen ? 'on' : ''}`} onClick={toggle}>
        Room
      </button>
    );
  }
  return (
    <>
      <button
        className={`onair ${room.onAir ? 'on' : ''}`}
        disabled={room.busy}
        title={room.onAir ? 'End the session' : 'Send the master to the room'}
        onClick={() => void setOnAir(!room.onAir)}
      >
        ON AIR
      </button>
      <button className={`rb-btn ${room.panelOpen ? 'on' : ''}`} onClick={toggle} title="Room link and listeners">
        {room.name} · 👥 {listeners}
      </button>
    </>
  );
}

function VisualsButton() {
  const open = useStore((s) => s.visuals.panelOpen);
  const blackout = useStore((s) => s.visuals.scene.blackout);
  return (
    <button
      className={`rb-btn ${open ? 'on' : ''}`}
      title="Room visuals"
      onClick={() =>
        update((s) => {
          s.visuals.panelOpen = !s.visuals.panelOpen;
          if (s.visuals.panelOpen) {
            s.room.panelOpen = false;
            s.room.requestsOpen = false;
            s.lyrics.panelOpen = false;
          }
        })
      }
    >
      Visuals{blackout ? ' ■' : ''}
    </button>
  );
}

export function RoomBar() {
  const learn = useStore((s) => s.ui.learn);
  const midi = useStore((s) => s.ui.midi);
  const libOpen = useStore((s) => s.library.open);
  const midiLabel =
    midi.status === 'connected' ? `FLX4: ${midi.name ?? 'connected'}`
    : midi.status === 'searching' ? 'FLX4: plug it in…'
    : midi.status === 'denied' ? 'MIDI blocked'
    : midi.status === 'unsupported' ? 'No Web MIDI'
    : 'Connect FLX4';
  return (
    <header className="roombar">
      <span className="logo">
        Shmee<span>Jay</span>
      </span>
      <MasterMeter />
      <div className="rb-spacer" />
      <RoomControls />
      <RequestsButton />
      <VisualsButton />
      <LyricsButton />
      <Btn id="room.talk" className="talk" showShiftLabel={false} />
      <button className={`rb-btn ${libOpen ? 'on' : ''}`} onClick={() => update((s) => void (s.library.open = !s.library.open))}>
        Library <kbd>Tab</kbd>
      </button>
      <button className={`rb-btn ${midi.status === 'connected' ? 'on' : ''}`} onClick={() => connectMidi()}>
        {midiLabel}
      </button>
      <button className={`rb-btn ${learn ? 'on' : ''}`} onClick={() => update((s) => void (s.ui.learn = !s.ui.learn))}>
        Learn <kbd>/</kbd>
      </button>
      <button className="rb-btn" onClick={() => update((s) => void (s.ui.settingsOpen = !s.ui.settingsOpen))}>
        Settings
      </button>
    </header>
  );
}
