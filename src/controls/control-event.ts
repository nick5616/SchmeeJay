// One event type for every input: mouse, keyboard, Web MIDI, and remote players.
import type { ControlId } from './registry';

export type InputSource = 'mouse' | 'keyboard' | 'midi' | 'remote';

export type ControlEvent =
  | { id: ControlId; type: 'press' | 'release'; source: InputSource }
  /** Absolute position for knobs, faders, switches: 0..1 (switches: 0, 0.5, 1). */
  | { id: ControlId; type: 'value'; value: number; source: InputSource }
  /**
   * Relative movement. Jog: revolutions (+ is clockwise), with the touched zone.
   * Encoder: detents (+ is clockwise).
   */
  | { id: ControlId; type: 'delta'; value: number; zone?: 'top' | 'side'; source: InputSource }
  /** Jog top touched or released. */
  | { id: ControlId; type: 'touch' | 'untouch'; source: InputSource };

type Handler = (e: ControlEvent) => void;
type Listener = (e: ControlEvent) => void;

let handler: Handler = () => {};
const listeners = new Set<Listener>();

/** The single entry point for every control change. */
export function dispatch(e: ControlEvent): void {
  handler(e);
  for (const l of listeners) l(e);
}

export function setControlHandler(h: Handler): void {
  handler = h;
}

/** Observe every dispatched event (learn mode, remote mirroring later). */
export function onControlEvent(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
