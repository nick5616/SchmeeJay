// Beat FX unit: one effect at a time, timed to the master deck's beat.
export const BEAT_FX_KINDS = ['echo', 'delay', 'pingPong', 'reverb', 'trans', 'flanger', 'phaser', 'roll', 'vinylBrake'] as const;
export type BeatFxKind = (typeof BEAT_FX_KINDS)[number];

export const BEAT_FX_LABELS: Record<BeatFxKind, string> = {
  echo: 'ECHO',
  delay: 'DELAY',
  pingPong: 'PING PONG',
  reverb: 'REVERB',
  trans: 'TRANS',
  flanger: 'FLANGER',
  phaser: 'PHASER',
  roll: 'ROLL',
  vinylBrake: 'VINYL BRAKE',
};

/** Effects that act once from the moment they turn on: rebuilt at every ON and OFF. */
const ONE_SHOT: readonly BeatFxKind[] = ['roll', 'vinylBrake'];
/** Longest roll or brake, seconds. */
const MAX_ONE_SHOT_SEC = 8;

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
    const oneShot = ONE_SHOT.includes(this.kind);
    if (kindChanged || (p.on && !wasOn && this.kind === 'trans') || (oneShot && p.on !== wasOn)) this.build();
    else if (timingChanged && !oneShot) this.retime();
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
    if (this.kind === 'roll' || this.kind === 'vinylBrake') {
      this.applyOneShotLevels(t);
      return;
    }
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

  /** Roll and vinyl brake: the dry signal stays until [oneShotAt], then the effect takes over. */
  private oneShotAt = 0;

  private applyOneShotLevels(t: number) {
    const dry = this.dry.gain;
    if (!this.on) {
      this.send.gain.setTargetAtTime(0, t, 0.01);
      dry.cancelScheduledValues(t);
      dry.setTargetAtTime(1, t, 0.005);
      return;
    }
    this.send.gain.setValueAtTime(1, t);
    const at = Math.max(t, this.oneShotAt);
    if (this.kind === 'vinylBrake') {
      // The brake replaces the sound outright; LEVEL/DEPTH doesn't apply.
      dry.cancelScheduledValues(t);
      dry.setValueAtTime(0, at);
      return;
    }
    // Roll: LEVEL/DEPTH balances the repeat against the track, equal power.
    const mix = this.level * (Math.PI / 2);
    dry.cancelScheduledValues(t);
    dry.setValueAtTime(dry.value, t);
    dry.setTargetAtTime(Math.cos(mix), at, 0.004);
    this.wet.gain.cancelScheduledValues(t);
    this.wet.gain.setTargetAtTime(Math.sin(mix), t, 0.004);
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
    this.wet.gain.cancelScheduledValues(0);
    this.wet.gain.value = 1;
    this.oneShotAt = 0;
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
      case 'phaser': {
        // Four all-pass stages swept by a beat-timed LFO; mixed with the dry signal they cut moving notches.
        let node: AudioNode = this.send;
        const sweep = ctx.createOscillator();
        sweep.type = 'sine';
        sweep.frequency.value = 1 / this.periodSec();
        const depth = keep(ctx.createGain());
        depth.gain.value = 700;
        sweep.connect(depth);
        for (let i = 0; i < 4; i++) {
          const ap = keep(ctx.createBiquadFilter());
          ap.type = 'allpass';
          ap.frequency.value = 900;
          ap.Q.value = 0.6;
          depth.connect(ap.frequency);
          node.connect(ap);
          node = ap;
        }
        node.connect(this.wet);
        sweep.start(this.nextBeatAt());
        this.lfo = sweep;
        break;
      }
      case 'roll': {
        if (!this.on) break;
        // Record one period from now, then repeat it: a delay line that feeds itself fully once the input closes.
        const len = Math.min(this.periodSec(), MAX_ONE_SHOT_SEC);
        const t0 = ctx.currentTime + 0.005;
        const d = keep(ctx.createDelay(MAX_ONE_SHOT_SEC + 0.1));
        d.delayTime.value = len;
        const capture = keep(ctx.createGain());
        capture.gain.setValueAtTime(0, 0);
        capture.gain.setValueAtTime(1, t0);
        capture.gain.setValueAtTime(0, t0 + len);
        const fb = keep(ctx.createGain());
        fb.gain.value = 1;
        this.send.connect(capture).connect(d);
        d.connect(fb).connect(d);
        d.connect(this.wet);
        this.oneShotAt = t0 + len;
        break;
      }
      case 'vinylBrake': {
        if (!this.on) break;
        // A growing delay slows the sound like a platter stopping: delay t²/2T gives speed 1 - t/T.
        const len = Math.min(this.periodSec(), MAX_ONE_SHOT_SEC);
        const t0 = ctx.currentTime + 0.005;
        const d = keep(ctx.createDelay(MAX_ONE_SHOT_SEC / 2 + 0.1));
        const curve = new Float32Array(128);
        for (let i = 0; i < curve.length; i++) {
          const x = (i / (curve.length - 1)) * len;
          curve[i] = (x * x) / (2 * len);
        }
        d.delayTime.setValueAtTime(0, 0);
        d.delayTime.setValueCurveAtTime(curve, t0, len);
        this.send.connect(d).connect(this.wet);
        this.wet.gain.setValueAtTime(1, t0 + len * 0.8);
        this.wet.gain.linearRampToValueAtTime(0, t0 + len);
        this.oneShotAt = t0;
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
