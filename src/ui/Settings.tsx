import { useEffect, useState } from 'react';
import { useStore, update, toast, getState } from '../state/shmeejay-state';
import { getEngine } from '../audio/engine';
import { connectMidi } from '../controls/midi';

const KEY = 'shmeejay.settings';

interface Saved {
  jogLook: 'turntable' | 'flx4';
  splitCue: boolean;
  speakerDeviceId: string;
  headphoneDeviceId: string;
}

export function loadSavedSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>;
    update((s) => {
      if (saved.jogLook) s.ui.jogLook = saved.jogLook;
      if (saved.splitCue !== undefined) s.mixer.splitCue = saved.splitCue;
      s.ui.speakerDeviceId = saved.speakerDeviceId ?? '';
      s.ui.headphoneDeviceId = saved.headphoneDeviceId ?? '';
      s.room.djName = localStorage.getItem('shmeejay.djName') || 'DJ';
    });
  } catch {
    /* ignore bad settings */
  }
}

function persist() {
  const s = getState();
  const saved: Saved = {
    jogLook: s.ui.jogLook,
    splitCue: s.mixer.splitCue,
    speakerDeviceId: s.ui.speakerDeviceId,
    headphoneDeviceId: s.ui.headphoneDeviceId,
  };
  localStorage.setItem(KEY, JSON.stringify(saved));
}

/** Apply saved output devices once the engine exists. */
export async function applyOutputDevices() {
  const e = getEngine();
  const s = getState();
  if (!e) return;
  try {
    if (s.ui.speakerDeviceId) await e.setSpeakerDevice(s.ui.speakerDeviceId);
    if (s.ui.headphoneDeviceId) await e.setHeadphoneDevice(s.ui.headphoneDeviceId);
  } catch {
    toast('A saved audio output is not available. Check Settings.');
  }
}

export function Settings() {
  const open = useStore((s) => s.ui.settingsOpen);
  const ui = useStore((s) => s.ui);
  const splitCue = useStore((s) => s.mixer.splitCue);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    if (!open) return;
    void navigator.mediaDevices?.enumerateDevices().then((all) => setOutputs(all.filter((d) => d.kind === 'audiooutput')));
  }, [open]);

  if (!open) return null;
  const setAndSave = (fn: Parameters<typeof update>[0]) => {
    update(fn);
    persist();
  };
  const canPickSpeakers = typeof (AudioContext.prototype as unknown as { setSinkId?: unknown }).setSinkId === 'function';

  return (
    <div className="settings">
      <div className="settings-head">
        <strong>Settings</strong>
        <button className="close" onClick={() => update((s) => void (s.ui.settingsOpen = false))}>
          ✕
        </button>
      </div>
      <label>
        Speakers (master)
        <select
          disabled={!canPickSpeakers}
          value={ui.speakerDeviceId}
          onChange={async (e) => {
            const id = e.target.value;
            setAndSave((s) => void (s.ui.speakerDeviceId = id));
            await getEngine()?.setSpeakerDevice(id).catch(() => toast('Could not switch speakers.'));
          }}
        >
          <option value="">System default</option>
          {outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Output ${i + 1}`}
            </option>
          ))}
        </select>
      </label>
      <label>
        Headphones (cue)
        <select
          value={ui.headphoneDeviceId}
          onChange={async (e) => {
            const id = e.target.value;
            setAndSave((s) => void (s.ui.headphoneDeviceId = id));
            await getEngine()?.setHeadphoneDevice(id).catch(() => toast('Could not switch headphones.'));
          }}
        >
          <option value="">Off</option>
          {outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Output ${i + 1}`}
            </option>
          ))}
        </select>
      </label>
      {outputs.length > 0 && outputs.every((o) => !o.label) && (
        <p className="hint">Device names appear after the browser is allowed to use the microphone (turn up MIC LEVEL once).</p>
      )}
      <label className="check">
        <input type="checkbox" checked={splitCue} onChange={(e) => setAndSave((s) => void (s.mixer.splitCue = e.target.checked))} />
        Split cue on one output: cue in the left ear, master in the right
      </label>
      <label>
        Jog look
        <select value={ui.jogLook} onChange={(e) => setAndSave((s) => void (s.ui.jogLook = e.target.value as 'turntable' | 'flx4'))}>
          <option value="turntable">Turntable (cover art platter)</option>
          <option value="flx4">Plain FLX4 jog</option>
        </select>
      </label>
      <button onClick={() => connectMidi()}>Connect DDJ-FLX4 (Web MIDI)</button>
      <p className="hint">
        Audio clock: {globalThis.crossOriginIsolated ? 'shared memory (best)' : 'messages (page is not cross-origin isolated)'}
        {getEngine() ? ` · ${getEngine()!.ctx.sampleRate} Hz · output latency ${Math.round(((getEngine()!.ctx.outputLatency || 0) + getEngine()!.ctx.baseLatency) * 1000)} ms` : ''}
      </p>
    </div>
  );
}
