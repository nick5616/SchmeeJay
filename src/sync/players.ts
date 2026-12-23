// The official embedded players, driven over their postMessage APIs (the same
// messages YouTube's IFrame API and SoundCloud's Widget API send), so no
// third-party script runs in our pages. The iframes are `credentialless`,
// which lets them load inside the cross-origin-isolated DJ app. The players
// stay visible and unmodified, as both services require.

export interface SyncPlayer {
  readonly element: HTMLIFrameElement;
  readonly ready: Promise<void>;
  play(): void;
  pause(): void;
  /** Seconds from the start of the media. */
  seek(sec: number): void;
  /** 0..100 */
  setVolume(v: number): void;
  mute(on: boolean): void;
  /** Where playback is now, in seconds (estimated between reports), or null before the first report. */
  currentTime(): number | null;
  isPlaying(): boolean;
  onEnded(fn: () => void): void;
  destroy(): void;
}

function frame(src: string): HTMLIFrameElement {
  const f = document.createElement('iframe');
  // Must be set before the frame navigates.
  f.setAttribute('credentialless', '');
  f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  f.src = src;
  return f;
}

/** Shared bookkeeping: last reported time and whether it's moving. */
class Clock {
  time: number | null = null;
  at = 0;
  playing = false;
  report(sec: number, playing = this.playing) {
    this.time = sec;
    this.at = performance.now();
    this.playing = playing;
  }
  now(): number | null {
    if (this.time === null) return null;
    return this.playing ? this.time + (performance.now() - this.at) / 1000 : this.time;
  }
}

const YT = 'https://www.youtube.com';

export function youTubePlayer(videoId: string): SyncPlayer {
  const params = new URLSearchParams({ enablejsapi: '1', playsinline: '1', rel: '0', origin: location.origin, widget_referrer: location.origin });
  const el = frame(`${YT}/embed/${encodeURIComponent(videoId)}?${params}`);
  const clock = new Clock();
  const ended: (() => void)[] = [];
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  let isReady = false;
  const post = (msg: object) => el.contentWindow?.postMessage(JSON.stringify({ ...msg, id: 1, channel: 'widget' }), YT);
  const command = (func: string, args: unknown[] = []) => post({ event: 'command', func, args });
  // Ask for events until the player answers.
  const listen = window.setInterval(() => post({ event: 'listening' }), 250);
  const onMessage = (e: MessageEvent) => {
    if (e.source !== el.contentWindow || e.origin !== YT || typeof e.data !== 'string') return;
    let m: { event?: string; info?: unknown };
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.event === 'onReady' || m.event === 'initialDelivery') {
      window.clearInterval(listen);
      if (!isReady) {
        isReady = true;
        resolveReady();
      }
    }
    if (m.event === 'infoDelivery' && m.info && typeof m.info === 'object') {
      const info = m.info as { currentTime?: number; playerState?: number };
      if (typeof info.playerState === 'number') clock.playing = info.playerState === 1;
      if (typeof info.currentTime === 'number') clock.report(info.currentTime);
      if (info.playerState === 0) ended.forEach((f) => f());
    }
    if (m.event === 'onStateChange' && typeof m.info === 'number') {
      const t = clock.now();
      clock.playing = m.info === 1;
      if (t !== null) clock.report(t);
      if (m.info === 0) ended.forEach((f) => f());
    }
  };
  window.addEventListener('message', onMessage);
  return {
    element: el,
    ready,
    play: () => command('playVideo'),
    pause: () => command('pauseVideo'),
    seek: (sec) => {
      command('seekTo', [sec, true]);
      clock.report(sec);
    },
    setVolume: (v) => command('setVolume', [Math.round(v)]),
    mute: (on) => command(on ? 'mute' : 'unMute'),
    currentTime: () => clock.now(),
    isPlaying: () => clock.playing,
    onEnded: (fn) => ended.push(fn),
    destroy() {
      window.clearInterval(listen);
      window.removeEventListener('message', onMessage);
      el.remove();
    },
  };
}

const SC = 'https://w.soundcloud.com';

export function soundCloudPlayer(trackUrl: string): SyncPlayer {
  const params = new URLSearchParams({ url: trackUrl, auto_play: 'false', visual: 'true', show_comments: 'false', show_teaser: 'false' });
  const el = frame(`${SC}/player/?${params}`);
  const clock = new Clock();
  const ended: (() => void)[] = [];
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  const post = (method: string, value?: unknown) => el.contentWindow?.postMessage(JSON.stringify(value === undefined ? { method } : { method, value }), SC);
  const onMessage = (e: MessageEvent) => {
    if (e.source !== el.contentWindow || e.origin !== SC || typeof e.data !== 'string') return;
    let m: { method?: string; value?: { currentPosition?: number } | number };
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    switch (m.method) {
      case 'ready':
        for (const ev of ['playProgress', 'play', 'pause', 'finish', 'seek']) post('addEventListener', ev);
        resolveReady();
        break;
      case 'playProgress':
        if (typeof m.value === 'object' && typeof m.value.currentPosition === 'number') clock.report(m.value.currentPosition / 1000, true);
        break;
      case 'play':
        clock.playing = true;
        break;
      case 'pause':
        clock.playing = false;
        break;
      case 'finish':
        clock.playing = false;
        ended.forEach((f) => f());
        break;
    }
  };
  window.addEventListener('message', onMessage);
  return {
    element: el,
    ready,
    play: () => post('play'),
    pause: () => post('pause'),
    seek: (sec) => {
      post('seekTo', Math.round(sec * 1000));
      clock.report(sec);
    },
    setVolume: (v) => post('setVolume', Math.round(v)),
    mute: (on) => post('setVolume', on ? 0 : 100),
    currentTime: () => clock.now(),
    isPlaying: () => clock.playing,
    onEnded: (fn) => ended.push(fn),
    destroy() {
      window.removeEventListener('message', onMessage);
      el.remove();
    },
  };
}
