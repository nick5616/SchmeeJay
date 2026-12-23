// Live inputs: audio from outside ShmeeJay (the Tidal app, Ableton, any app,
// a mic) captured from an input device or a shared window/tab, into a live strip.
import { getEngine } from './engine';
import { getState, toast, update, type LiveId, type LiveSource } from '../state/shmeejay-state';

/** Capture settings for music: no voice processing, 48 kHz stereo. */
const MUSIC_AUDIO: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  sampleRate: 48000,
  channelCount: 2,
};

const streams: Partial<Record<LiveId, MediaStream>> = {};

export async function listInputDevices(): Promise<MediaDeviceInfo[]> {
  const all = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
}

/** Names that suggest a virtual cable, which is the best way to bring in an app. */
export function isVirtualDevice(label: string): boolean {
  return /blackhole|vb-?audio|cable|loopback|soundflower|voicemeeter/i.test(label);
}

function set(id: LiveId, source: LiveSource, status: 'off' | 'starting' | 'on' | 'error', error?: string) {
  update((s) => {
    s.mixer.live[id].source = source;
    s.mixer.live[id].status = status;
    s.mixer.live[id].error = error;
  });
}

function stop(id: LiveId) {
  const old = streams[id];
  streams[id] = undefined;
  getEngine()?.connectLive(id, null);
  old?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
}

/** The stream feeding a live input, if any (the video lane uses captured video later). */
export function liveStream(id: LiveId): MediaStream | null {
  return streams[id] ?? null;
}

export async function openLiveDevice(id: LiveId, deviceId: string): Promise<void> {
  stop(id);
  set(id, { kind: 'device', deviceId, label: '' }, 'starting');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...MUSIC_AUDIO, deviceId: { exact: deviceId } } });
    const track = stream.getAudioTracks()[0];
    streams[id] = stream;
    getEngine()?.connectLive(id, stream);
    track.onended = () => {
      stop(id);
      set(id, { kind: 'none' }, 'error', 'The input device was disconnected.');
    };
    set(id, { kind: 'device', deviceId, label: track.label || 'Input device' }, 'on');
  } catch (err) {
    set(id, { kind: 'none' }, 'error', `Could not open the input: ${(err as Error).message}`);
  }
}

type DisplayOptions = DisplayMediaStreamOptions & {
  systemAudio?: 'include' | 'exclude';
  windowAudio?: 'exclude' | 'window' | 'system';
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
};

/** Share a window, tab, or screen with its audio. Must run from a click. */
export async function captureLiveAudio(id: LiveId): Promise<void> {
  stop(id);
  set(id, { kind: 'none' }, 'starting');
  let stream: MediaStream;
  try {
    const opts: DisplayOptions = {
      video: true,
      audio: MUSIC_AUDIO,
      systemAudio: 'include',
      windowAudio: 'window',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
    };
    stream = await navigator.mediaDevices.getDisplayMedia(opts);
  } catch {
    set(id, { kind: 'none' }, 'off');
    return;
  }
  const audio = stream.getAudioTracks()[0];
  const video = stream.getVideoTracks()[0];
  if (!audio) {
    stream.getTracks().forEach((t) => t.stop());
    set(id, { kind: 'none' }, 'error', 'No audio came with that share. Pick a tab or window and turn on "Share audio".');
    return;
  }
  const surface = (video?.getSettings() as MediaTrackSettings & { displaySurface?: string }).displaySurface ?? 'window';
  const label = video?.label || audio.label || 'Shared audio';
  if (/youtube/i.test(label)) {
    toast('YouTube can\'t be captured into the room. Paste the link as a request or sync-lane video instead.');
    stream.getTracks().forEach((t) => t.stop());
    set(id, { kind: 'none' }, 'off');
    return;
  }
  streams[id] = stream;
  getEngine()?.connectLive(id, stream);
  audio.onended = () => {
    stop(id);
    set(id, { kind: 'none' }, 'off');
  };
  if (surface === 'monitor') {
    const s = getState();
    if (!s.ui.speakerDeviceId || s.ui.speakerDeviceId === 'default') {
      toast('Whole-screen audio also captures ShmeeJay itself. Send ShmeeJay to headphones or another output (Settings) to avoid a feedback loop.');
    }
  }
  set(id, { kind: 'capture', label, surface }, 'on');
}

export function clearLive(id: LiveId): void {
  stop(id);
  set(id, { kind: 'none' }, 'off');
}
