import { useEffect, useState } from 'react';
import { useStore } from '../state/shmeejay-state';
import { control, isControlId } from '../controls/registry';
import { keyFor } from '../controls/keyboard';

/** Learn mode: the hovered control's printed name, its job, and its shortcut. */
export function LearnTip() {
  const learn = useStore((s) => s.ui.learn);
  const hovered = useStore((s) => s.ui.hovered);
  const [pt, setPt] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (!learn) return;
    const move = (e: PointerEvent) => setPt({ x: e.clientX, y: e.clientY });
    window.addEventListener('pointermove', move);
    return () => window.removeEventListener('pointermove', move);
  }, [learn]);
  if (!learn) return null;
  if (!hovered || !isControlId(hovered)) {
    return <div className="learn-banner">Learn mode: hover any control to see what it does. Press / to exit.</div>;
  }
  const def = control(hovered);
  const key = keyFor(hovered);
  const left = Math.min(pt.x + 18, window.innerWidth - 320);
  const top = Math.min(pt.y + 18, window.innerHeight - 160);
  return (
    <div className="learn-tip" style={{ left, top }}>
      <div className="lt-name">{def.label}</div>
      <div className="lt-job">{def.job}</div>
      {def.shiftJob && (
        <div className="lt-shift">
          <b>SHIFT{def.shiftLabel ? ` (${def.shiftLabel})` : ''}:</b> {def.shiftJob}
        </div>
      )}
      {key && <div className="lt-key">Key: {key}</div>}
    </div>
  );
}
