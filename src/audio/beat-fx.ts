// Beat FX unit: one effect at a time, timed to the master deck's beat.
export const BEAT_FX_KINDS = ['echo', 'delay', 'pingPong', 'reverb', 'trans', 'flanger'] as const;
export type BeatFxKind = (typeof BEAT_FX_KINDS)[number];

export const BEAT_FX_LABELS: Record<BeatFxKind, string> = {
  echo: 'ECHO',
  delay: 'DELAY',
  pingPong: 'PING PONG',
  reverb: 'REVERB',
  trans: 'TRANS',
  flanger: 'FLANGER',
};

export const BEAT_VALUES = [1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16];

export function beatLabel(beats: number): string {
  if (beats === 0.25) return '1/4';
  if (beats === 0.5) return '1/2';
  if (beats === 0.75) return '3/4';
  return `${beats}`;
}

export class BeatFx {
  readonly input: GainNode;
  readonly output: GainNode;
  private dry: GainNode;
  private send: GainNode;
  private wet: GainNode;
  private nodes: AudioNode[] = [];
  private lfo: OscillatorNode | null = null;
  private kind: BeatFxKind = 'echo';
  private beats = 1;
  private bpm = 120;
  private level = 0.5;
  private on = false;
  private nextBeatAt: () => number = () => this.ctx.currentTime;

  constructor(private ctx: AudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.send = ctx.createGain();
    this.wet = ctx.createGain();
    this.send.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.input.connect(this.send);
    this.wet.connect(this.output);
    this.build();
  }

  /** Supplies the AudioContext time of the master deck's next beat, to start LFOs in phase. */
  setBeatSource(fn: () => number) {
    this.nextBeatAt = fn;
  }

  configure(p: { kind: BeatFxKind; beats: number; bpm: number; level: number; on: boolean }) {
    const bpm = p.bpm > 0 ? p.bpm : 120;
    const kindChanged = p.kind !== this.kind;
    const timingChanged = Math.abs(bpm - this.bpm) > 0.01 || p.beats !== this.beats;
    const wasOn = this.on;
    this.kind = p.kind;
    this.beats = p.beats;
    this.bpm = bpm;
    this.level = p.level;
    this.on = p.on;
    // Rebuild on a new effect, or to restart the gate in phase when TRANS turns on.
    if (kindChanged || (p.on && !wasOn && this.kind === 'trans')) this.build();
    else if (timingChanged) this.retime();
    this.applyLevels();
  }

  /** Follow a tempo or beat change without cutting echo tails. */
  private retime() {
    const t = this.ctx.currentTime;
    const period = Math.min(this.periodSec(), 2.9);
    for (const p of this.delayTimes) p.setTargetAtTime(period, t, 0.02);
    if (this.lfo) this.lfo.frequency.setTargetAtTime(1 / this.periodSec(), t, 0.02);
  }

  private delayTimes: AudioParam[] = [];

  private periodSec(): number {
    return (60 / this.bpm) * this.beats;
  }

  private applyLevels() {
    const t = this.ctx.currentTime;
    const g = this.on ? this.level : 0;
    this.send.gain.setTargetAtTime(this.kind === 'trans' ? 0 : g, t, 0.01);
    if (this.kind === 'trans') {
      // Depth sets how far the gate closes.
      this.dry.gain.setTargetAtTime(this.on ? 1 - this.level / 2 : 1, t, 0.005);
    } else {
      this.dry.gain.setTargetAtTime(1, t, 0.01);
    }
    if (this.lfoDepth) this.lfoDepth.gain.setTargetAtTime(this.on ? this.level / 2 : 0, t, 0.005);
  }

  private lfoDepth: GainNode | null = null;

  private build() {
    const ctx = this.ctx;
    for (const n of this.nodes) n.disconnect();
    this.nodes = [];
    if (this.lfo) {
      this.lfo.stop();
      this.lfo.disconnect();
      this.lfo = null;
    }
    this.lfoDepth = null;
    this.delayTimes = [];
    this.send.disconnect();
    this.dry.gain.cancelScheduledValues(0);
    const period = Math.min(this.periodSec(), 2.9);
    const keep = <T extends AudioNode>(n: T) => {
      this.nodes.push(n);
      return n;
    };

    switch (this.kind) {
      case 'echo':
      case 'delay': {
        const d = keep(ctx.createDelay(3));
        d.delayTime.value = period;
        this.delayTimes.push(d.delayTime);
        const fb = keep(ctx.createGain());
        fb.gain.value = this.kind === 'echo' ? 0.55 : 0;
        const tone = keep(ctx.createBiquadFilter());
        tone.type = 'lowpass';
        tone.frequency.value = 7000;
        this.send.connect(d);
        d.connect(tone).connect(fb).connect(d);
        tone.connect(this.wet);
        break;
      }
      case 'pingPong': {
        const dl = keep(ctx.createDelay(3));
        const dr = keep(ctx.createDelay(3));
        dl.delayTime.value = period;
        dr.delayTime.value = period;
        this.delayTimes.push(dl.delayTime, dr.delayTime);
        const fb = keep(ctx.createGain());
        fb.gain.value = 0.5;
        const pl = keep(ctx.createStereoPanner());
        const pr = keep(ctx.createStereoPanner());
        pl.pan.value = -1;
        pr.pan.value = 1;
        this.send.connect(dl);
        dl.connect(pl).connect(this.wet);
        dl.connect(dr);
        dr.connect(pr).connect(this.wet);
        dr.connect(fb).connect(dl);
        break;
      }
      case 'reverb': {
        const conv = keep(ctx.createConvolver());
        conv.buffer = impulse(ctx, 0.6 + Math.min(4, this.beats) * 0.5);
        this.send.connect(conv).connect(this.wet);
        break;
      }
      case 'flanger': {
        const d = keep(ctx.createDelay(0.05));
        d.delayTime.value = 0.004;
        const fb = keep(ctx.createGain());
        fb.gain.value = 0.6;
        this.send.connect(d);
        d.connect(fb).connect(d);
        d.connect(this.wet);
        const lfo = ctx.createOscillator();
        lfo.type = 'triangle';
        lfo.frequency.value = 1 / this.periodSec();
        const depth = keep(ctx.createGain());
        depth.gain.value = 0.003;
        lfo.connect(depth).connect(d.delayTime);
        lfo.start(this.nextBeatAt());
        this.lfo = lfo;
        break;
      }
      case 'trans': {
        const lfo = ctx.createOscillator();
        lfo.type = 'square';
        lfo.frequency.value = 1 / this.periodSec();
        const depth = keep(ctx.createGain());
        depth.gain.value = 0;
        lfo.connect(depth).connect(this.dry.gain);
        lfo.start(this.nextBeatAt());
        this.lfo = lfo;
        this.lfoDepth = depth;
        break;
      }
    }
  }
}

function impulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(seconds * ctx.sampleRate);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
  }
  return buf;
}
