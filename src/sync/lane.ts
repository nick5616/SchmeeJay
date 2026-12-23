// The sync lane on one device: load the embed for a cue, start it at the
// cue's room time, and keep it within a few hundred milliseconds of where the
// room is by seeking when it drifts.
import type { SyncCue } from '../room/protocol';
import { soundCloudPlayer, youTubePlayer, type SyncPlayer } from './players';

/** Seek when the player is this far from the room. */
const DRIFT_S = 0.35;
const MIN_SEEK_GAP_MS = 2500;

/** Where a cue should be, in seconds into the media, at room time `now`. */
export function cuePosition(cue: SyncCue, now: number): number {
  return Math.max(0, (now - cue.startAt + cue.offsetMs) / 1000);
}

export class SyncLane {
  private player: SyncPlayer | null = null;
  private cue: SyncCue | null = null;
  private startTimer = 0;
  private driftTimer = 0;
  private lastSeek = 0;
  private volume = 100;
  /** When this device started playing, for tests (performance.now()). */
  startedAt: number | null = null;

  constructor(
    private host: HTMLElement,
    private roomNow: () => number,
    private onEnded: (cue: SyncCue) => void,
  ) {}

  current(): SyncCue | null {
    return this.cue;
  }

  playerTime(): number | null {
    return this.player?.currentTime() ?? null;
  }

  async load(cue: SyncCue): Promise<void> {
    this.stop();
    this.cue = cue;
    const player = cue.kind === 'youtube' ? youTubePlayer(cue.mediaId) : soundCloudPlayer(cue.mediaId);
    this.player = player;
    this.host.append(player.element);
    player.onEnded(() => {
      if (this.cue === cue) {
        const c = cue;
        this.stop();
        this.onEnded(c);
      }
    });
    await player.ready;
    if (this.player !== player) return;
    player.setVolume(this.volume);
    const wait = cue.startAt - this.roomNow();
    if (wait > 0) {
      // Get the start buffered, then wait for the shared moment.
      player.seek(cue.offsetMs / 1000);
      player.pause();
      this.startTimer = window.setTimeout(() => this.start(player), wait);
    } else {
      this.start(player);
    }
  }

  private start(player: SyncPlayer) {
    if (this.player !== player || !this.cue) return;
    const cue = this.cue;
    const late = this.roomNow() - cue.startAt;
    if (late > 150) player.seek(cuePosition(cue, this.roomNow()));
    player.play();
    this.startedAt = performance.now();
    this.lastSeek = performance.now();
    this.driftTimer = window.setInterval(() => this.correct(), 500);
  }

  private correct() {
    const p = this.player;
    const cue = this.cue;
    if (!p || !cue) return;
    const t = p.currentTime();
    if (t === null || !p.isPlaying()) return;
    const want = cuePosition(cue, this.roomNow());
    if (Math.abs(t - want) > DRIFT_S && performance.now() - this.lastSeek > MIN_SEEK_GAP_MS) {
      this.lastSeek = performance.now();
      p.seek(want);
    }
  }

  setVolume(v: number): void {
    this.volume = Math.round(Math.max(0, Math.min(100, v)));
    this.player?.setVolume(this.volume);
  }

  stop(): void {
    window.clearTimeout(this.startTimer);
    window.clearInterval(this.driftTimer);
    this.player?.destroy();
    this.player = null;
    this.cue = null;
    this.startedAt = null;
  }
}
