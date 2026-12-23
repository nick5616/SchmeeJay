import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ListenerApp } from './ListenerApp';
import { useListener, listenerAnalyser, receivedFrames, listenerClock, listenerMediaRoom } from '../room/listener-room';
import './listen.css';

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__listener = {
    getState: useListener.getState,
    analyser: listenerAnalyser,
    frames: receivedFrames,
    clock: listenerClock,
    room: listenerMediaRoom,
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ListenerApp />
  </StrictMode>,
);
