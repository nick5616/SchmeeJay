// The sampler: 8 slots shared by both decks, preloaded with synthesized one-shots.
// Loading your own samples into slots comes later.

export const SAMPLE_NAMES = ['KICK', 'SNARE', 'CLAP', 'HAT', 'HORN', 'SIREN', 'LASER', 'SUB DROP'];

type Voice = (ctx: OfflineAudioContext) => void;

function env(ctx: OfflineAudioContext, node: AudioNode, attack: number, decay: number, peak = 1): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 0);
  g.gain.linearRampToValueAtTime(peak, attack);
  g.gain.exponentialRampToValueAtTime(0.001, attack + decay);
  node.connect(g).connect(ctx.destination);
  return g;
}

function noise(ctx: OfflineAudioContext, seconds: number): AudioBufferSourceNode {
  const b = ctx.createBuffer(1, Math.floor(seconds * ctx.sampleRate), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource();
  s.buffer = b;
  return s;
}

const voices: Voice[] = [
  (ctx) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(160, 0);
    o.frequency.exponentialRampToValueAtTime(45, 0.12);
    env(ctx, o, 0.002, 0.45, 1);
    o.start();
  },
  (ctx) => {
    const n = noise(ctx, 0.3);
    const bp = ctx.createBiquadFilter();
    bp.type = 'highpass';
    bp.frequency.value = 1200;
    n.connect(bp);
    env(ctx, bp, 0.001, 0.2, 0.7);
    const o = ctx.createOscillator();
    o.frequency.value = 190;
    env(ctx, o, 0.001, 0.12, 0.5);
    n.start();
    o.start();
  },
  (ctx) => {
    for (const t of [0, 0.012, 0.024]) {
      const n = noise(ctx, 0.25);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1500;
      bp.Q.value = 0.8;
      n.connect(bp);
      const g = env(ctx, bp, 0.001, t === 0.024 ? 0.18 : 0.02, 0.8);
      g.gain.cancelScheduledValues(0);
      g.gain.setValueAtTime(0, 0);
      g.gain.setValueAtTime(0.8, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + (t === 0.024 ? 0.18 : 0.02));
      n.start();
    }
  },
  (ctx) => {
    const n = noise(ctx, 0.1);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    n.connect(hp);
    env(ctx, hp, 0.001, 0.06, 0.5);
    n.start();
  },
  (ctx) => {
    for (const f of [440, 554, 659]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, 0);
      g.gain.linearRampToValueAtTime(0.18, 0.02);
      g.gain.setValueAtTime(0.18, 0.5);
      g.gain.linearRampToValueAtTime(0, 0.7);
      o.connect(g).connect(ctx.destination);
      o.start();
    }
  },
  (ctx) => {
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(600, 0);
    for (let i = 0; i < 6; i++) o.frequency.linearRampToValueAtTime(i % 2 ? 600 : 1100, 0.15 * (i + 1));
    const g = ctx.createGain();
    g.gain.value = 0.15;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(0.9);
  },
  (ctx) => {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(2400, 0);
    o.frequency.exponentialRampToValueAtTime(120, 0.25);
    env(ctx, o, 0.001, 0.3, 0.3);
    o.start();
  },
  (ctx) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, 0);
    o.frequency.exponentialRampToValueAtTime(30, 1.4);
    env(ctx, o, 0.01, 1.5, 0.9);
    o.start();
  },
];

export class Sampler {
  readonly output: GainNode;
  private buffers: AudioBuffer[] = [];
  private playing = new Map<number, AudioBufferSourceNode>();

  constructor(private ctx: AudioContext) {
    this.output = ctx.createGain();
    this.output.gain.value = 0.8;
  }

  async init() {
    this.buffers = await Promise.all(
      voices.map(async (voice) => {
        const off = new OfflineAudioContext(1, Math.floor(this.ctx.sampleRate * 1.6), this.ctx.sampleRate);
        voice(off);
        return off.startRendering();
      }),
    );
  }

  play(slot: number) {
    const buf = this.buffers[slot];
    if (!buf) return;
    this.stop(slot);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.output);
    src.onended = () => {
      if (this.playing.get(slot) === src) this.playing.delete(slot);
    };
    src.start();
    this.playing.set(slot, src);
  }

  stop(slot: number) {
    const s = this.playing.get(slot);
    if (s) {
      s.stop();
      this.playing.delete(slot);
    }
  }

  isPlaying(slot: number): boolean {
    return this.playing.has(slot);
  }
}
