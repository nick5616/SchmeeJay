// The shared room clock. The room server is the time source: clients send a
// burst of 8 pings on join, then one every 2 seconds, keep the samples with the
// shortest round trip, and estimate their offset the way NTP does.

export interface ClockSample {
  /** Local send time, ms. */
  t0: number;
  /** Server time in the reply, ms. */
  ts: number;
  /** Local receive time, ms. */
  t1: number;
}

/** Samples kept for the estimate. */
const WINDOW = 24;
/** Of those, how many shortest round trips are averaged. */
const BEST = 4;

/**
 * Offset (server minus local, ms) and the round trip of the samples used.
 * The shortest round trips have the least queuing delay, so they're the most
 * symmetric and the most accurate.
 */
export function estimateOffset(samples: ClockSample[]): { offset: number; rtt: number } | null {
  if (samples.length === 0) return null;
  const best = samples
    .slice(-WINDOW)
    .map((s) => ({ rtt: s.t1 - s.t0, offset: s.ts - (s.t0 + s.t1) / 2 }))
    .filter((s) => s.rtt >= 0)
    .sort((a, b) => a.rtt - b.rtt)
    .slice(0, BEST);
  if (best.length === 0) return null;
  // Weight by how short each round trip is.
  let wsum = 0;
  let osum = 0;
  for (const s of best) {
    const w = 1 / (1 + s.rtt);
    wsum += w;
    osum += s.offset * w;
  }
  return { offset: osum / wsum, rtt: best[0].rtt };
}

const localNow = () => performance.timeOrigin + performance.now();

export class RoomClock {
  private samples: ClockSample[] = [];
  private ws: WebSocket | null = null;
  private timer = 0;
  private seq = 0;
  private closed = false;
  offset = 0;
  rtt = Infinity;
  synced = false;
  private listeners = new Set<() => void>();

  constructor(private url: string) {}

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    window.clearInterval(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Current room time, ms. */
  now(): number {
    return localNow() + this.offset;
  }

  /** Room time (ms) at which an AudioContext time is being rendered. */
  roomTimeOfContext(ctx: BaseAudioContext, contextTime: number): number {
    return this.now() + (contextTime - ctx.currentTime) * 1000;
  }

  private connect() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      for (let i = 0; i < 8; i++) window.setTimeout(() => this.ping(), i * 60);
      window.clearInterval(this.timer);
      this.timer = window.setInterval(() => this.ping(), 2000);
    };
    ws.onmessage = (e) => {
      const t1 = localNow();
      try {
        const m = JSON.parse(e.data as string) as { t0: number; ts: number };
        this.samples.push({ t0: m.t0, ts: m.ts, t1 });
        if (this.samples.length > 64) this.samples.splice(0, this.samples.length - 64);
        const est = estimateOffset(this.samples);
        if (est) {
          this.offset = est.offset;
          this.rtt = est.rtt;
          this.synced = this.samples.length >= 4;
          for (const l of this.listeners) l();
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      window.clearInterval(this.timer);
      if (!this.closed) window.setTimeout(() => this.connect(), 2000);
    };
  }

  private ping() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ i: ++this.seq, t0: localNow() }));
  }
}

export function clockUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/clock`;
}
