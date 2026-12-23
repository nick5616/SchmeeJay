import { useEffect } from 'react';
import { useStore } from './state/shmeejay-state';
import { installHandlers } from './controls/handlers';
import { installKeyboard } from './controls/keyboard';
import { initLibrary } from './library/library';
import { RoomBar } from './ui/RoomBar';
import { DeckHeader } from './ui/DeckHeader';
import { Waveforms } from './ui/Waveforms';
import { Flx4Panel } from './ui/Flx4Panel';
import { LiveStrips } from './ui/LiveStrips';
import { RoomPanel, FloatingReactions } from './ui/RoomPanel';
import { VisualsPanel } from './ui/VisualsPanel';
import { RequestsDrawer, SyncWindow } from './ui/RequestsDrawer';
import { installVisuals } from './visuals/dj-visuals';
import { installLyrics } from './lyrics/dj-lyrics';
import { LyricsPanel } from './ui/LyricsPanel';
import { LibraryWindow } from './ui/LibraryWindow';
import { LearnTip } from './ui/LearnTip';
import { Settings, loadSavedSettings } from './ui/Settings';
import { Toast } from './ui/Toast';
import { StartGate } from './ui/StartGate';

installHandlers();
loadSavedSettings();

export function App() {
  const ready = useStore((s) => s.ui.audioReady);
  useEffect(() => {
    void initLibrary();
    const stopVisuals = installVisuals();
    const stopKeys = installKeyboard();
    const stopLyrics = installLyrics();
    return () => {
      stopLyrics();
      stopKeys();
      stopVisuals();
    };
  }, []);
  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      <RoomBar />
      <section className="decks-area">
        <div className="deck-headers">
          <DeckHeader deck={1} />
          <DeckHeader deck={2} />
        </div>
        <Waveforms />
        <LibraryWindow />
        <FloatingReactions />
      </section>
      <section className="deck-bottom">
        <Flx4Panel />
        <LiveStrips />
      </section>
      <Settings />
      <RoomPanel />
      <VisualsPanel />
      <LyricsPanel />
      <RequestsDrawer />
      <SyncWindow />
      <LearnTip />
      <Toast />
      {!ready && <StartGate />}
    </div>
  );
}
