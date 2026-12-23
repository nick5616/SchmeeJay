import { useEffect, useRef } from 'react';
import { getEngine, deckGrid, effectiveTempo } from '../audio/engine';
import { getState, deckAnalysis, deckTrack } from '../state/shmeejay-state';
import { onFrame } from './frame';
import { drawScrolling } from './waveform-draw';

/** Seconds of real time visible across the strip at zoom 1. */
const WINDOW_SEC = 8;

/** Both decks' scrolling waveforms, stacked, scaled by tempo so matched beats line up. */
export function Waveforms() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext('2d')!;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.floor(c.clientWidth * dpr);
      c.height = Math.floor(c.clientHeight * dpr);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(c);
    resize();
    const off = onFrame(() => {
      const s = getState();
      const engine = getEngine();
      const dpr = window.devicePixelRatio || 1;
      const lane = Math.floor(c.height / 2);
      for (const d of [1, 2] as const) {
        const y = (d - 1) * lane;
        const a = deckAnalysis(s, d);
        const pos = engine?.decks[d].position().sec ?? 0;
        const track = deckTrack(s, d);
        drawScrolling(
          g,
          0,
          y,
          c.width,
          lane - (d === 1 ? dpr : 0),
          s.decks[d].status === 'ready' ? (a?.waveform ?? null) : null,
          pos,
          (WINDOW_SEC / s.ui.waveZoom) * effectiveTempo(s, d),
          {
            grid: deckGrid(s, d),
            phrases: a?.phrases ?? [],
            hotCues: track?.hotCues ?? [],
            memoryCues: track?.memoryCues ?? [],
            cueSec: s.decks[d].cuePointSec,
            loop: s.decks[d].loop,
          },
          dpr,
        );
      }
    });
    return () => {
      off();
      ro.disconnect();
    };
  }, []);
  return <canvas className="waveforms" ref={canvas} />;
}
