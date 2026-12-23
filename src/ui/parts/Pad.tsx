import { useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { dispatch } from '../../controls/control-event';
import type { DeckId } from '../../controls/registry';
import { useStore } from '../../state/shmeejay-state';
import { padInfo } from '../pad-info';
import { learnProps } from './learn';

export function Pad({ deck, i }: { deck: DeckId; i: number }) {
  const info = useStore(useShallow((s) => padInfo(s, deck, i)));
  const held = useStore((s) => s.decks[deck].heldPads.includes(i));
  const id = `deck${deck}.pad${(i + 1) as 1}` as const;
  const down = useRef(false);
  const release = () => {
    if (!down.current) return;
    down.current = false;
    dispatch({ id, type: 'release', source: 'mouse' });
  };
  return (
    <button
      className={`pad ${held ? 'held' : ''} ${info.dim ? 'dim' : ''}`}
      style={{ ['--pad-color' as string]: info.color }}
      {...learnProps(id)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        down.current = true;
        dispatch({ id, type: 'press', source: 'mouse' });
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span>{info.label}</span>
    </button>
  );
}
