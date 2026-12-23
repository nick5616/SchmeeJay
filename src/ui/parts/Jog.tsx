import { useEffect, useMemo, useRef } from 'react';
import { dispatch } from '../../controls/control-event';
import type { DeckId } from '../../controls/registry';
import { useStore, deckTrack } from '../../state/shmeejay-state';
import { getEngine } from '../../audio/engine';
import { SEC_PER_REV } from '../../controls/deck-actions';
import { onFrame } from '../frame';
import { learnProps } from './learn';
import { DropTarget } from './DropTarget';

/** Inner radius fraction treated as the top plate (touch to scratch); outside is the side ring. */
const TOP_RADIUS = 0.8;

export function Jog({ deck, size }: { deck: DeckId; size: number }) {
  const look = useStore((s) => s.ui.jogLook);
  const vinyl = useStore((s) => s.decks[deck].vinyl);
  const artwork = useStore((s) => deckTrack(s, deck)?.artwork);
  const loaded = useStore((s) => s.decks[deck].status === 'ready');
  const artUrl = useMemo(() => (artwork ? URL.createObjectURL(artwork) : null), [artwork]);
  useEffect(() => () => void (artUrl && URL.revokeObjectURL(artUrl)), [artUrl]);
  const platter = useRef<HTMLDivElement>(null);
  const drag = useRef<{ zone: 'top' | 'side'; last: number } | null>(null);

  useEffect(
    () =>
      onFrame(() => {
        const engine = getEngine();
        if (!engine || !platter.current) return;
        const pos = engine.decks[deck].position();
        const deg = ((pos.sec / SEC_PER_REV) * 360) % 360;
        platter.current.style.transform = `rotate(${deg}deg)`;
      }),
    [deck],
  );

  const angleOf = (e: React.PointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    return { angle: Math.atan2(dy, dx), radius: Math.hypot(dx, dy) / (r.width / 2) };
  };

  return (
    <DropTarget deck={deck}>
      <div
        className={`jog ${look} ${vinyl ? 'vinyl' : ''}`}
        style={{ width: size, height: size }}
        {...learnProps(`deck${deck}.jog`)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const { angle, radius } = angleOf(e, e.currentTarget);
          const zone = radius < TOP_RADIUS ? 'top' : 'side';
          drag.current = { zone, last: angle };
          if (zone === 'top') dispatch({ id: `deck${deck}.jog`, type: 'touch', source: 'mouse' });
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const { angle } = angleOf(e, e.currentTarget);
          let d = angle - drag.current.last;
          if (d > Math.PI) d -= 2 * Math.PI;
          if (d < -Math.PI) d += 2 * Math.PI;
          drag.current.last = angle;
          if (d !== 0) dispatch({ id: `deck${deck}.jog`, type: 'delta', value: d / (2 * Math.PI), zone: drag.current.zone, source: 'mouse' });
        }}
        onPointerUp={() => {
          if (drag.current?.zone === 'top') dispatch({ id: `deck${deck}.jog`, type: 'untouch', source: 'mouse' });
          drag.current = null;
        }}
        onPointerCancel={() => {
          if (drag.current?.zone === 'top') dispatch({ id: `deck${deck}.jog`, type: 'untouch', source: 'mouse' });
          drag.current = null;
        }}
        onWheel={(e) => dispatch({ id: `deck${deck}.jog`, type: 'delta', value: -Math.sign(e.deltaY) * 0.03, zone: 'side', source: 'mouse' })}
      >
        <div className="jog-ring" />
        <div className="jog-top">
          <div className="jog-platter" ref={platter}>
            {look === 'turntable' && (
              <div className="jog-record" style={artUrl ? { backgroundImage: `url(${artUrl})` } : undefined}>
                {!artUrl && <span className="jog-label">{loaded ? 'SHMEEJAY' : ''}</span>}
              </div>
            )}
            <div className="jog-marker" />
          </div>
          {look === 'flx4' && <div className="jog-logo">FLX4</div>}
        </div>
      </div>
    </DropTarget>
  );
}
