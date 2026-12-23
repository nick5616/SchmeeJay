// Keyboard shortcuts. Each key presses a control, so it goes through the same
// dispatch as the mouse and MIDI. Shift on the keyboard is SHIFT on both decks.
import { dispatch } from './control-event';
import type { ControlId } from './registry';
import { getState, update } from '../state/shmeejay-state';

type KeyAction =
  | { kind: 'button'; id: ControlId }
  | { kind: 'step'; id: ControlId; step: number; read: () => number }
  | { kind: 'jog'; id: ControlId; revs: number }
  | { kind: 'app'; run: () => void };

const pads1 = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyQ', 'KeyW', 'KeyE', 'KeyR'];
const pads2 = ['Digit7', 'Digit8', 'Digit9', 'Digit0', 'KeyU', 'KeyI', 'KeyO', 'KeyP'];

export const KEYMAP: Record<string, KeyAction> = {
  KeyZ: { kind: 'button', id: 'deck1.cue' },
  KeyX: { kind: 'button', id: 'deck1.play' },
  KeyC: { kind: 'button', id: 'deck1.sync' },
  KeyA: { kind: 'button', id: 'deck1.loopIn' },
  KeyS: { kind: 'button', id: 'deck1.loopOut' },
  KeyD: { kind: 'button', id: 'deck1.reloopExit' },
  KeyF: { kind: 'jog', id: 'deck1.jog', revs: -0.08 },
  KeyG: { kind: 'jog', id: 'deck1.jog', revs: 0.08 },
  KeyM: { kind: 'button', id: 'deck2.cue' },
  Comma: { kind: 'button', id: 'deck2.play' },
  Period: { kind: 'button', id: 'deck2.sync' },
  KeyJ: { kind: 'button', id: 'deck2.loopIn' },
  KeyK: { kind: 'button', id: 'deck2.loopOut' },
  KeyL: { kind: 'button', id: 'deck2.reloopExit' },
  Semicolon: { kind: 'jog', id: 'deck2.jog', revs: -0.08 },
  Quote: { kind: 'jog', id: 'deck2.jog', revs: 0.08 },
  KeyB: { kind: 'step', id: 'mixer.crossfader', step: -0.1, read: () => getState().mixer.crossfader },
  KeyN: { kind: 'step', id: 'mixer.crossfader', step: 0.1, read: () => getState().mixer.crossfader },
  ArrowLeft: { kind: 'button', id: 'deck1.load' },
  ArrowRight: { kind: 'button', id: 'deck2.load' },
  Tab: { kind: 'button', id: 'browse' },
  KeyT: { kind: 'button', id: 'room.talk' },
  KeyV: { kind: 'button', id: 'visuals.next' },
  KeyH: { kind: 'button', id: 'visuals.blackout' },
  Slash: { kind: 'app', run: () => update((s) => void (s.ui.learn = !s.ui.learn)) },
};
pads1.forEach((code, i) => (KEYMAP[code] = { kind: 'button', id: `deck1.pad${(i + 1) as 1}` }));
pads2.forEach((code, i) => (KEYMAP[code] = { kind: 'button', id: `deck2.pad${(i + 1) as 1}` }));

/** Human-readable key for a control, for learn mode. */
export function keyFor(id: ControlId): string | null {
  const codes = Object.entries(KEYMAP)
    .filter(([, a]) => 'id' in a && a.id === id)
    .map(([c]) => c.replace(/^Key|^Digit/, '').replace('Comma', ',').replace('Period', '.').replace('Semicolon', ';').replace('Quote', "'").replace('Arrow', '').replace('Slash', '/'));
  return codes.length ? codes.join(' / ') : null;
}

function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

const held = new Set<string>();

export function installKeyboard(): () => void {
  const down = (e: KeyboardEvent) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Shift') {
      dispatch({ id: 'deck1.shift', type: 'press', source: 'keyboard' });
      dispatch({ id: 'deck2.shift', type: 'press', source: 'keyboard' });
      return;
    }
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      e.preventDefault();
      dispatch({ id: 'browse', type: 'delta', value: e.code === 'ArrowUp' ? -1 : 1, source: 'keyboard' });
      return;
    }
    const a = KEYMAP[e.code];
    if (!a) return;
    e.preventDefault();
    if (a.kind === 'step') {
      dispatch({ id: a.id, type: 'value', value: a.read() + a.step, source: 'keyboard' });
      return;
    }
    if (a.kind === 'jog') {
      dispatch({ id: a.id, type: 'delta', value: a.revs, zone: 'side', source: 'keyboard' });
      return;
    }
    if (e.repeat || held.has(e.code)) return;
    held.add(e.code);
    if (a.kind === 'app') a.run();
    else dispatch({ id: a.id, type: 'press', source: 'keyboard' });
  };
  const up = (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
      dispatch({ id: 'deck1.shift', type: 'release', source: 'keyboard' });
      dispatch({ id: 'deck2.shift', type: 'release', source: 'keyboard' });
      return;
    }
    if (!held.delete(e.code)) return;
    const a = KEYMAP[e.code];
    if (a?.kind === 'button') dispatch({ id: a.id, type: 'release', source: 'keyboard' });
  };
  const blur = () => {
    for (const code of held) {
      const a = KEYMAP[code];
      if (a?.kind === 'button') dispatch({ id: a.id, type: 'release', source: 'keyboard' });
    }
    held.clear();
  };
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
  };
}
