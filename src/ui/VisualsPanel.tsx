// The DJ's Visuals panel: a preview of the room scene, quick scene buttons,
// palette, intensity, Auto, blackout, who may change the scene, and the
// projector window.
import { useEffect, useState } from 'react';
import { getState, useStore, update } from '../state/shmeejay-state';
import { LyricsLayer } from '../lyrics/LyricsLayer';
import { djShownLyrics } from '../lyrics/dj-lyrics';
import { Btn, Knob } from './parts/controls';
import { VisualsCanvas } from '../visuals/VisualsCanvas';
import { PALETTES, PALETTE_NAMES, lyricsLook } from '../visuals/scene';
import { closeProjector, djSource, openProjector, setFlashLimiter, setLocked, setOverlay, setPalette } from '../visuals/dj-visuals';
import { updateRoomSettings } from '../room/dj-room';
import type { VisualsHandle } from '../visuals/loop';

let preview: VisualsHandle | null = null;
const onHandle = (h: VisualsHandle | null) => {
  preview = h;
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__djVisuals = h;
};

function Stats() {
  const [text, setText] = useState('');
  useEffect(() => {
    const t = window.setInterval(() => {
      const st = preview?.renderer.stats;
      if (!st) return setText('');
      setText(`${Math.round(st.fps)} fps · ${st.width}×${st.height}${st.limiting ? ' · limiting flashes' : ''}`);
    }, 500);
    return () => window.clearInterval(t);
  }, []);
  return <span className="vp-stats">{text}</span>;
}

export function VisualsPanel() {
  const open = useStore((s) => s.visuals.panelOpen);
  const scene = useStore((s) => s.visuals.scene);
  const flashLimiter = useStore((s) => s.visuals.flashLimiter);
  const projectorOpen = useStore((s) => s.visuals.projectorOpen);
  const room = useStore((s) => s.room);
  if (!open) return null;
  const overlay = (type: 'trackCard' | 'reactions') => (scene.layers.find((l) => l.type === type)?.opacity ?? 0) > 0;
  const owner = room.participants.find((p) => p.identity === scene.ownerId);
  const byOther = room.status === 'open' && owner && !owner.roles.includes('dj');
  return (
    <div className="settings visuals-panel">
      <div className="settings-head">
        <strong>Visuals</strong>
        <button className="close" onClick={() => update((s) => void (s.visuals.panelOpen = false))}>
          ✕
        </button>
      </div>
      <div className="vp-preview">
        <VisualsCanvas source={djSource} flashLimiter={flashLimiter} batterySaver={false} onHandle={onHandle} fallback={<div className="vp-nogl">WebGL2 is off in this browser, so visuals can't be drawn here.</div>} />
        <LyricsLayer shown={djShownLyrics} look={() => lyricsLook(getState().visuals.scene)} className="vp-lyrics" />
        {scene.blackout && <span className="vp-black">BLACKOUT</span>}
      </div>
      <div className="vp-sub">
        {room.status === 'open' ? 'Listeners see this scene, timed to what they hear.' : 'Open a room to share visuals with listeners.'}
        {byOther && <> Set by {owner!.name}.</>}
        {' '}
        <Stats />
      </div>
      <div className="vp-presets">
        {([1, 2, 3, 4, 5, 6, 7, 8] as const).map((n) => (
          <Btn key={n} id={`visuals.preset${n}`} className="vp-preset" showShiftLabel={false} />
        ))}
      </div>
      <div className="vp-row">
        <Btn id="visuals.next" className="vp-btn" />
        <Btn id="visuals.auto" className="vp-btn" />
        <Btn id="visuals.blackout" className="vp-btn vp-blackout" />
        <Knob id="visuals.intensity" size={40} label="INTENSITY" />
      </div>
      <div className="vp-palettes">
        {PALETTE_NAMES.map((n) => (
          <button
            key={n}
            className={`vp-swatch ${scene.palette === n ? 'on' : ''}`}
            title={PALETTES[n].label}
            aria-label={`Palette ${PALETTES[n].label}`}
            style={{ background: `linear-gradient(90deg, ${PALETTES[n].colors.slice(1).join(', ')})` }}
            onClick={() => setPalette(n)}
          />
        ))}
      </div>
      <div className="vp-toggles">
        <label>
          <input type="checkbox" checked={overlay('trackCard')} onChange={(e) => setOverlay('trackCard', e.target.checked)} />
          Track card
        </label>
        <label>
          <input type="checkbox" checked={overlay('reactions')} onChange={(e) => setOverlay('reactions', e.target.checked)} />
          Reactions
        </label>
        <label title="Only you can change the room visuals">
          <input type="checkbox" checked={scene.locked} onChange={(e) => setLocked(e.target.checked)} />
          Lock room scene
        </label>
        <label title="A room setting: any listener may push their look to everyone">
          <input
            type="checkbox"
            disabled={room.status !== 'open'}
            checked={!!room.settings?.listenersCanSetRoomVisuals}
            onChange={(e) => room.settings && void updateRoomSettings({ ...room.settings, listenersCanSetRoomVisuals: e.target.checked })}
          />
          Listeners can change it for everyone
        </label>
        <label title="Keeps flashing to three times a second or less on this computer's screens">
          <input
            type="checkbox"
            checked={flashLimiter}
            onChange={(e) => {
              if (!e.target.checked && !confirm('Turn off the flash limiter on this computer? Fast flashing can trigger seizures in people with photosensitive epilepsy. Listeners keep their own limiters.')) return;
              setFlashLimiter(e.target.checked);
            }}
          />
          Flash limiter
        </label>
      </div>
      <div className="vp-row">
        <button className={`rb-btn ${projectorOpen ? 'on' : ''}`} onClick={() => (projectorOpen ? closeProjector() : openProjector())}>
          {projectorOpen ? 'Close projector window' : 'Projector window'}
        </button>
        <span className="vp-sub">Keys: V next scene, H blackout.</span>
      </div>
    </div>
  );
}
