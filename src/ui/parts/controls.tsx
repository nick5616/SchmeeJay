// Generic on-screen controls. Each sends ControlEvents; none changes state directly.
import { useRef, type CSSProperties, type ReactNode } from 'react';
import { dispatch } from '../../controls/control-event';
import { control, type ControlId } from '../../controls/registry';
import { useStore } from '../../state/shmeejay-state';
import { controlLit, controlValue } from '../control-values';
import { learnProps } from './learn';

const DRAG_PX_FULL_RANGE = 220;

export function Btn(props: {
  id: ControlId;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  showShiftLabel?: boolean;
}) {
  const lit = useStore((s) => controlLit(s, props.id));
  const def = control(props.id);
  const down = useRef(false);
  const release = () => {
    if (!down.current) return;
    down.current = false;
    dispatch({ id: props.id, type: 'release', source: 'mouse' });
  };
  return (
    <div className="btn-wrap" style={props.style} {...learnProps(props.id)}>
      <button
        className={`btn ${props.className ?? ''} ${lit ? 'lit' : ''}`}
        aria-label={def.label}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          down.current = true;
          dispatch({ id: props.id, type: 'press', source: 'mouse' });
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onContextMenu={(e) => e.preventDefault()}
      >
        {props.children ?? def.label}
      </button>
      {props.showShiftLabel !== false && def.shiftLabel && <span className="shift-label">{def.shiftLabel}</span>}
    </div>
  );
}

export function Knob(props: { id: ControlId; size?: number; label?: string; style?: CSSProperties; bipolar?: boolean }) {
  const value = useStore((s) => controlValue(s, props.id));
  const def = control(props.id);
  const size = props.size ?? 46;
  const start = useRef<{ y: number; v: number } | null>(null);
  const angle = -135 + value * 270;
  const set = (v: number) => dispatch({ id: props.id, type: 'value', value: Math.max(0, Math.min(1, v)), source: 'mouse' });
  const bip = props.bipolar ?? def.defaultValue === 0.5;
  const arcFrom = bip ? Math.min(0.5, value) : 0;
  const arcTo = bip ? Math.max(0.5, value) : value;
  return (
    <div className="knob-wrap" style={props.style} {...learnProps(props.id)}>
      <div
        className="knob"
        role="slider"
        aria-label={def.label}
        aria-valuenow={Math.round(value * 100)}
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { y: e.clientY, v: value };
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          const fine = e.shiftKey ? 0.25 : 1;
          set(start.current.v + ((start.current.y - e.clientY) / DRAG_PX_FULL_RANGE) * fine);
        }}
        onPointerUp={() => (start.current = null)}
        onDoubleClick={() => set(def.defaultValue ?? 0)}
        onWheel={(e) => set(value - Math.sign(e.deltaY) * 0.02)}
      >
        <svg viewBox="0 0 100 100" className="knob-arc">
          <path d={arc(arcFrom, arcTo)} />
        </svg>
        <div className="knob-cap" style={{ transform: `rotate(${angle}deg)` }}>
          <span className="knob-pointer" />
        </div>
      </div>
      <span className="ctl-label">{props.label ?? def.label}</span>
    </div>
  );
}

function arc(from: number, to: number): string {
  const r = 46;
  const p = (v: number) => {
    const a = ((-135 + v * 270 - 90) * Math.PI) / 180;
    return `${50 + r * Math.cos(a)} ${50 + r * Math.sin(a)}`;
  };
  if (to - from < 0.001) return '';
  const large = (to - from) * 270 > 180 ? 1 : 0;
  return `M ${p(from)} A ${r} ${r} 0 ${large} 1 ${p(to)}`;
}

export function Fader(props: {
  id: ControlId;
  length: number;
  orientation: 'vertical' | 'horizontal';
  /** Vertical faders: value 1 at the top (volume) or at the bottom (tempo). */
  topIsOne?: boolean;
  label?: string;
  style?: CSSProperties;
  center?: boolean;
}) {
  const value = useStore((s) => controlValue(s, props.id));
  const def = control(props.id);
  const start = useRef<{ p: number; v: number } | null>(null);
  const vertical = props.orientation === 'vertical';
  const topIsOne = props.topIsOne ?? true;
  // Fraction along the track from top (vertical) or left (horizontal).
  const frac = vertical ? (topIsOne ? 1 - value : value) : value;
  const thumb = 34;
  const travel = props.length - thumb;
  const set = (v: number) => dispatch({ id: props.id, type: 'value', value: Math.max(0, Math.min(1, v)), source: 'mouse' });
  return (
    <div className={`fader-wrap ${props.orientation}`} style={props.style} {...learnProps(props.id)}>
      <div
        className={`fader ${props.orientation}`}
        role="slider"
        aria-label={def.label}
        aria-valuenow={Math.round(value * 100)}
        style={vertical ? { height: props.length } : { width: props.length }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { p: vertical ? e.clientY : e.clientX, v: value };
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const scale = (vertical ? rect.height : rect.width) / props.length;
          const deltaPx = ((vertical ? e.clientY : e.clientX) - start.current.p) / scale;
          const fine = e.shiftKey ? 0.2 : 1;
          let dv = (deltaPx / travel) * fine;
          if (vertical && topIsOne) dv = -dv;
          set(start.current.v + dv);
        }}
        onPointerUp={() => (start.current = null)}
        onDoubleClick={() => set(def.defaultValue ?? 0)}
        onWheel={(e) => set(value + (vertical && topIsOne ? -1 : 1) * Math.sign(e.deltaY) * 0.02)}
      >
        <div className="fader-slot" />
        {props.center && <div className="fader-center" />}
        <div
          className="fader-thumb"
          style={vertical ? { top: frac * travel, height: thumb } : { left: frac * travel, width: thumb }}
        />
      </div>
      {props.label !== '' && <span className="ctl-label">{props.label ?? def.label}</span>}
    </div>
  );
}

export function Encoder(props: { id: ControlId; size?: number; style?: CSSProperties }) {
  const def = control(props.id);
  const acc = useRef<{ y: number; moved: boolean } | null>(null);
  const size = props.size ?? 60;
  return (
    <div className="knob-wrap" style={props.style} {...learnProps(props.id)}>
      <div
        className="encoder"
        style={{ width: size, height: size }}
        role="button"
        aria-label={def.label}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          acc.current = { y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          if (!acc.current) return;
          const dy = e.clientY - acc.current.y;
          if (Math.abs(dy) >= 14) {
            acc.current.y = e.clientY;
            acc.current.moved = true;
            dispatch({ id: props.id, type: 'delta', value: Math.sign(dy), source: 'mouse' });
          }
        }}
        onPointerUp={() => {
          if (acc.current && !acc.current.moved) {
            dispatch({ id: props.id, type: 'press', source: 'mouse' });
            dispatch({ id: props.id, type: 'release', source: 'mouse' });
          }
          acc.current = null;
        }}
        onWheel={(e) => dispatch({ id: props.id, type: 'delta', value: Math.sign(e.deltaY), source: 'mouse' })}
      >
        <div className="encoder-ridges" />
      </div>
      <span className="ctl-label">{def.label}</span>
    </div>
  );
}

export function ChSelect(props: { style?: CSSProperties }) {
  const value = useStore((s) => controlValue(s, 'fx.chSelect'));
  const positions: [number, string][] = [[0, '1'], [0.5, '2'], [1, 'MASTER']];
  return (
    <div className="chselect" style={props.style} {...learnProps('fx.chSelect')}>
      <div className="chselect-track">
        {positions.map(([v, label]) => (
          <button
            key={label}
            className={`chselect-pos ${Math.abs(value - v) < 0.01 ? 'on' : ''}`}
            onClick={() => dispatch({ id: 'fx.chSelect', type: 'value', value: v, source: 'mouse' })}
          >
            {label}
          </button>
        ))}
      </div>
      <span className="ctl-label">CH SELECT</span>
    </div>
  );
}
