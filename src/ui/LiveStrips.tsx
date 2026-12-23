// Live input strips beside the FLX4 replica: a source picker, TRIM, 3-band EQ,
// filter, fader, CUE, and crossfader assign for audio from outside ShmeeJay.
import { useEffect, useState } from 'react';
import { Btn, Fader, Knob } from './parts/controls';
import { LevelMeter } from './parts/LevelMeter';
import { learnProps } from './parts/learn';
import { dispatch } from '../controls/control-event';
import { useStore, type LiveId } from '../state/shmeejay-state';
import { clearLive, isVirtualDevice, listInputDevices, captureLiveAudio, openLiveDevice } from '../audio/live-input';
import { controlValue } from './control-values';

const CAPTURE = '__capture__';
const NONE = '';

function AssignSwitch({ n }: { n: LiveId }) {
  const id = `live${n}.assign` as const;
  const value = useStore((s) => controlValue(s, id));
  return (
    <div className="chselect live-assign" {...learnProps(id)}>
      <div className="chselect-track">
        {([[0, 'A'], [0.5, 'THRU'], [1, 'B']] as const).map(([v, label]) => (
          <button
            key={label}
            className={`chselect-pos ${Math.abs(value - v) < 0.01 ? 'on' : ''}`}
            onClick={() => dispatch({ id, type: 'value', value: v, source: 'mouse' })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SourcePicker({ n, devices, refresh }: { n: LiveId; devices: MediaDeviceInfo[]; refresh: () => void }) {
  const l = useStore((s) => s.mixer.live[n]);
  const value = l.source.kind === 'device' ? l.source.deviceId : l.source.kind === 'capture' ? CAPTURE : NONE;
  return (
    <select
      className="live-source"
      value={value}
      title="Pick a virtual cable (BlackHole, VB-CABLE) for an app, or share a window or tab with audio"
      onFocus={refresh}
      onChange={(e) => {
        const v = e.target.value;
        if (v === NONE) clearLive(n);
        else if (v === CAPTURE) void captureLiveAudio(n);
        else void openLiveDevice(n, v).then(refresh);
      }}
    >
      <option value={NONE}>No source</option>
      <option value={CAPTURE}>{l.source.kind === 'capture' ? l.source.label : 'Window or tab…'}</option>
      <optgroup label="Input devices">
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {(isVirtualDevice(d.label) ? '★ ' : '') + (d.label || `Input ${i + 1}`)}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function LiveStrip({ n, devices, refresh }: { n: LiveId; devices: MediaDeviceInfo[]; refresh: () => void }) {
  const l = useStore((s) => s.mixer.live[n]);
  const p = `live${n}` as const;
  const status =
    l.status === 'error' ? l.error
    : l.status === 'starting' ? 'Starting…'
    : l.status === 'on' ? (l.source.kind === 'capture' ? `Sharing ${l.source.surface}` : 'Live')
    : 'Off';
  return (
    <div className={`live-strip ${l.status}`} data-live={n}>
      <div className="live-head">
        <span className="live-name">LIVE {n}</span>
        <span className={`live-dot ${l.status}`} />
      </div>
      <SourcePicker n={n} devices={devices} refresh={refresh} />
      <div className="live-status" title={status}>{status}</div>
      <div className="live-knobs">
        <Knob id={`${p}.trim`} size={30} />
        <Knob id={`${p}.hi`} size={30} />
        <Knob id={`${p}.mid`} size={30} />
        <Knob id={`${p}.low`} size={30} />
        <Knob id={`${p}.filter`} size={30} bipolar />
      </div>
      <div className="live-fader-row">
        <LevelMeter live={n} height={104} />
        <Fader id={`${p}.fader`} length={110} orientation="vertical" label="" />
      </div>
      <Btn id={`${p}.cue`} className="small hpcue" />
      <AssignSwitch n={n} />
    </div>
  );
}

export function LiveStrips() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = () => void listInputDevices().then(setDevices);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, []);
  return (
    <aside className="live-strips" aria-label="Live inputs">
      <LiveStrip n={1} devices={devices} refresh={refresh} />
      <LiveStrip n={2} devices={devices} refresh={refresh} />
    </aside>
  );
}
