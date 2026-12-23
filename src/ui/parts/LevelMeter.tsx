import { useEffect, useRef } from 'react';
import type { DeckId } from '../../controls/registry';
import { getEngine } from '../../audio/engine';
import { onFrame } from '../frame';

const LEDS = 15;

/** Channel level indicator: post-trim, pre-fader peak, with a short hold. */
export function LevelMeter({ deck, live, height }: { deck?: DeckId; live?: 1 | 2; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let buf: Float32Array<ArrayBuffer> | null = null;
    let level = 0;
    return onFrame(() => {
      const engine = getEngine();
      const el = ref.current;
      if (!engine || !el) return;
      const a = live ? engine.live[live].meter : engine.channels[deck ?? 1].meter;
      buf ??= new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      const db = peak > 0 ? 20 * Math.log10(peak) : -100;
      const target = Math.max(0, Math.min(1, (db + 42) / 42));
      level = target > level ? target : level * 0.92;
      const lit = Math.round(level * LEDS);
      const leds = el.children;
      for (let i = 0; i < LEDS; i++) (leds[LEDS - 1 - i] as HTMLElement).classList.toggle('on', i < lit);
    });
  }, [deck, live]);
  return (
    <div className="level-meter" ref={ref} style={{ height }}>
      {Array.from({ length: LEDS }, (_, i) => (
        <span key={i} className={`led ${i < 2 ? 'red' : i < 5 ? 'orange' : ''}`} />
      ))}
    </div>
  );
}
