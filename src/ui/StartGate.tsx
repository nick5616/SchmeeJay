import { useState } from 'react';
import { startEngine } from '../audio/engine';
import { bindDecksToEngine } from '../controls/deck-actions';
import { update } from '../state/shmeejay-state';
import { applyOutputDevices } from './Settings';

/** Browsers only start audio after a click, so ShmeeJay starts behind one. */
export function StartGate() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await startEngine();
      bindDecksToEngine();
      await applyOutputDevices();
      update((s) => void (s.ui.audioReady = true));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="start-gate">
      <div className="sg-card">
        <div className="logo big">
          Shmee<span>Jay</span>
        </div>
        <p>Deck mode · DDJ-FLX4 layout</p>
        <button className="sg-start" onClick={start} disabled={busy} autoFocus>
          {busy ? 'Starting audio…' : 'Start'}
        </button>
        {error && <p className="sg-error">{error}</p>}
        <p className="sg-hint">
          Desktop Chrome or Edge recommended. Drop audio files on a deck to play, or press Tab for the library. Press / for learn mode.
        </p>
      </div>
    </div>
  );
}
