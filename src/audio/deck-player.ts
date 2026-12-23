// Main-thread side of one deck: owns the AudioWorkletNode and reads its clock.
import { CLOCK, type DeckCommand, type DeckReport } from './worklets/deck-protocol';
import type { PcmAudio } from './aiff';

export interface DeckPosition {
  sec: number;
  lengthSec: number;
  /** Transport is in play state. */
  playing: boolean;
  /** Audio is moving (playing, scratching, or scrubbing). */
  moving: boolean;
  /** Track seconds advanced per real second. */
  speed: number;
}

export const sharedMemory = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true;

export class DeckPlayer {
  readonly node: AudioWorkletNode;
  private clock: Float64Array;
  private onEnded: () => void = () => {};
  private onStopped: () => void = () => {};

  constructor(private ctx: AudioContext) {
    this.node = new AudioWorkletNode(ctx, 'shmeejay-deck', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    if (sharedMemory) {
      const buffer = new SharedArrayBuffer(Float64Array.BYTES_PER_ELEMENT * CLOCK.SIZE);
      this.clock = new Float64Array(buffer);
      this.send({ type: 'clock', buffer });
    } else {
      this.clock = new Float64Array(CLOCK.SIZE);
    }
    this.node.port.onmessage = (e: MessageEvent<DeckReport>) => {
      const m = e.data;
      if (m.type === 'clock') this.clock.set(m.values);
      else if (m.type === 'ended') this.onEnded();
      else if (m.type === 'stopped') this.onStopped();
    };
  }

  on(handlers: { ended?: () => void; stopped?: () => void }) {
    if (handlers.ended) this.onEnded = handlers.ended;
    if (handlers.stopped) this.onStopped = handlers.stopped;
  }

  send(cmd: DeckCommand, transfer: Transferable[] = []) {
    this.node.port.postMessage(cmd, transfer);
  }

  load(pcm: PcmAudio) {
    const length = pcm.channels[0].length;
    const copy = (src: Float32Array) => {
      const buf = sharedMemory ? new SharedArrayBuffer(length * 4) : new ArrayBuffer(length * 4);
      const out = new Float32Array(buf);
      out.set(src);
      return out;
    };
    const left = copy(pcm.channels[0]);
    const right = pcm.channels.length > 1 ? copy(pcm.channels[1]) : left;
    const transfer: Transferable[] = sharedMemory ? [] : right === left ? [left.buffer] : [left.buffer, right.buffer];
    this.send({ type: 'load', left, right, length, sampleRate: pcm.sampleRate }, transfer);
    // Until the worklet writes its first quantum, report the new track at 0.
    this.clock[CLOCK.POSITION] = 0;
    this.clock[CLOCK.LENGTH] = length;
    this.clock[CLOCK.SAMPLE_RATE] = pcm.sampleRate;
    this.clock[CLOCK.MOVING] = 0;
    this.clock[CLOCK.PLAYING] = 0;
  }

  /** Position as heard at the speakers right now. */
  position(): DeckPosition {
    const c = this.clock;
    const rate = c[CLOCK.SAMPLE_RATE] || this.ctx.sampleRate;
    const moving = c[CLOCK.MOVING] === 1;
    let frames = c[CLOCK.POSITION];
    if (moving) {
      const elapsed = heardContextTime(this.ctx) - c[CLOCK.CONTEXT_TIME];
      frames += c[CLOCK.SPEED] * elapsed * this.ctx.sampleRate;
    }
    const length = c[CLOCK.LENGTH];
    frames = Math.max(0, Math.min(length, frames));
    return {
      sec: frames / rate,
      lengthSec: length / rate,
      playing: c[CLOCK.PLAYING] === 1,
      moving,
      speed: (c[CLOCK.SPEED] * this.ctx.sampleRate) / rate,
    };
  }

  sampleRate(): number {
    return this.clock[CLOCK.SAMPLE_RATE] || this.ctx.sampleRate;
  }
}

/** The AudioContext time of the sample leaving the speakers now. */
export function heardContextTime(ctx: AudioContext): number {
  if (typeof ctx.getOutputTimestamp === 'function') {
    const ts = ctx.getOutputTimestamp();
    if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    }
  }
  return ctx.currentTime - (ctx.outputLatency || 0) - ctx.baseLatency;
}
