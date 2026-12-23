// React host for the lyrics overlay (the projector window uses LyricsOverlay directly).
import { useEffect, useLayoutEffect, useRef } from 'react';
import { LyricsOverlay } from './overlay';
import type { ShownLyrics } from './pick';
import type { LyricsLook } from '../visuals/scene';

export function LyricsLayer(props: { shown: () => ShownLyrics[]; look: () => LyricsLook; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const fns = useRef(props);
  useLayoutEffect(() => {
    fns.current = props;
  });
  useEffect(() => {
    const overlay = new LyricsOverlay(host.current!, () => fns.current.shown(), () => fns.current.look()).start();
    return () => overlay.stop();
  }, []);
  return <div ref={host} className={props.className} />;
}
