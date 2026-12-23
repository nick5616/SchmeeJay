// The deck player. One instance per deck, running on the audio thread.
// It owns the playhead: the main thread sends commands and reads the clock.
import { SoundTouch } from 'soundtouchjs';
import { CLOCK, type DeckCommand, type DeckReport } from './deck-protocol';

/** Frames of crossfade used for jumps and loop wraps, to avoid clicks. */
const XFADE = 96;
/** Source frames fed to SoundTouch per refill. */
const ST_CHUNK = 512;
/** Scratch: how quickly the playhead chases the platter, in seconds. */
const SCRATCH_CHASE_SEC = 0.015;
/** Pitch bend decay time constant, in seconds. */
const BEND_DECAY_SEC = 0.12;
/** Clock posts per second when SharedArrayBuffer is unavailable. */
const FALLBACK_POST_EVERY = 4;

class DeckProcessor extends AudioWorkletProcessor {
  private left: Float32Array | null = null;
  private right: Float32Array | null = null;
  private length = 0;
  private srcRate = sampleRate;
  private ratio = 1;

  private pos = 0;
  private playing = false;
  private tempo = 1;
  private masterTempo = false;
  private keyShift = 0;
  private bend = 0;

  private scratching = false;
  private scrubbing = false;
  private target = 0;
  private velocity = 0;

  private loopActive = false;
  private loopStart = 0;
  private loopEnd = 0;
  private rollActive = false;
  private rollStart = 0;
  private rollLength = 0;
  private reverse = false;
  /** Slip position: where the track would be if no slip effect were running. */
  private shadow: number | null = null;
  private brakeRemaining = 0;
  private brakeTotal = 0;
  private transOn = false;
  private transBeats = 0.25;
  private gate = 1;
  private bpm = 0;
  private firstBeatSec = 0;

  private xfFrom = 0;
  private xfRemain = 0;

  private st = new SoundTouch();
  private stActive = false;
  private stIn = new Float32Array(ST_CHUNK * 2);
  private stOut = new Float32Array(128 * 2);

  private clock: Float64Array | null = null;
  private seq = 0;
  private quanta = 0;
  private endedSent = false;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<DeckCommand>) => this.command(e.data);
  }

  private post(msg: DeckReport) {
    this.port.postMessage(msg);
  }

  private command(c: DeckCommand) {
    switch (c.type) {
      case 'clock':
        this.clock = new Float64Array(c.buffer);
        break;
      case 'load':
        this.left = c.left;
        this.right = c.right;
        this.length = c.length;
        this.srcRate = c.sampleRate;
        this.ratio = c.sampleRate / sampleRate;
        this.pos = 0;
        this.playing = false;
        this.loopActive = false;
        this.rollActive = false;
        this.reverse = false;
        this.shadow = null;
        this.brakeRemaining = 0;
        this.transOn = false;
        this.xfRemain = 0;
        this.endedSent = false;
        this.bpm = 0;
        this.leaveSoundTouch();
        break;
      case 'unload':
        this.left = this.right = null;
        this.length = 0;
        this.playing = false;
        break;
      case 'play':
        this.playing = true;
        this.brakeRemaining = 0;
        this.endedSent = false;
        if (this.pos >= this.length) this.pos = 0;
        break;
      case 'pause':
        this.playing = false;
        this.brakeRemaining = 0;
        this.leaveSoundTouch();
        break;
      case 'seek':
        this.jumpTo(c.frame);
        if (this.shadow !== null) this.shadow = this.pos;
        break;
      case 'shift': {
        const from = this.stActive ? this.soundTouchHeardPosition() : this.pos;
        this.jumpTo(from + c.frames);
        if (this.shadow !== null) this.shadow += c.frames;
        break;
      }
      case 'tempo':
        this.tempo = c.value;
        break;
      case 'masterTempo':
        this.masterTempo = c.on;
        break;
      case 'keyShift':
        this.keyShift = c.semitones;
        break;
      case 'bend':
        this.bend = Math.max(-0.9, Math.min(0.9, this.bend + c.amount));
        break;
      case 'scratch':
        this.scratching = c.on;
        this.scrubbing = false;
        this.target = this.pos;
        this.velocity = 0;
        if (c.on) this.leaveSoundTouch();
        break;
      case 'jog':
        if (this.scratching) {
          this.target += c.frames;
        } else if (!this.playing) {
          if (!this.scrubbing) {
            this.scrubbing = true;
            this.target = this.pos;
            this.velocity = 0;
          }
          this.target += c.frames;
        }
        break;
      case 'loop':
        this.loopActive = c.active;
        this.loopStart = c.start;
        this.loopEnd = c.end;
        if (c.jump) this.jumpTo(c.start);
        break;
      case 'roll':
        if (c.on && c.start !== undefined && c.length) {
          if (this.shadow === null) this.shadow = this.pos;
          this.rollActive = true;
          this.rollStart = c.start;
          this.rollLength = c.length;
          this.jumpTo(c.start);
        } else if (!c.on && this.rollActive) {
          this.rollActive = false;
          this.endSlip();
        }
        break;
      case 'reverse':
        if (c.on && !this.reverse) {
          if (this.shadow === null) this.shadow = this.pos;
          this.reverse = true;
          this.leaveSoundTouch();
        } else if (!c.on && this.reverse) {
          this.reverse = false;
          this.endSlip();
        }
        break;
      case 'brake':
        if (this.playing) {
          this.brakeTotal = Math.max(1, Math.round(c.seconds * sampleRate));
          this.brakeRemaining = this.brakeTotal;
          this.leaveSoundTouch();
        }
        break;
      case 'trans':
        this.transOn = c.on;
        if (c.beats) this.transBeats = c.beats;
        break;
      case 'grid':
        this.bpm = c.bpm;
        this.firstBeatSec = c.firstBeatSec;
        break;
    }
  }

  private endSlip() {
    if (this.rollActive || this.reverse || this.shadow === null) return;
    const back = this.shadow;
    this.shadow = null;
    this.jumpTo(back);
  }

  private jumpTo(frame: number) {
    const moving = this.playing || this.scratching || this.scrubbing;
    if (moving && this.left) {
      this.xfFrom = this.pos;
      this.xfRemain = XFADE;
    }
    this.pos = Math.max(0, Math.min(this.length, frame));
    this.target = this.pos;
    this.endedSent = false;
    if (this.stActive) this.st.clear();
  }

  private leaveSoundTouch() {
    if (!this.stActive) return;
    this.pos = this.soundTouchHeardPosition();
    this.stActive = false;
    this.st.clear();
  }

  /** Cubic Hermite read from one channel; silence outside the track. */
  private read(ch: Float32Array, p: number): number {
    const i = Math.floor(p);
    if (i < 0 || i >= this.length) return 0;
    const f = p - i;
    const xm1 = i > 0 ? ch[i - 1] : ch[i];
    const x0 = ch[i];
    const x1 = i + 1 < this.length ? ch[i + 1] : 0;
    const x2 = i + 2 < this.length ? ch[i + 2] : 0;
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + x0;
  }

  /** Move the playhead, wrapping loops and rolls. Returns false at the end of the track. */
  private advance(speed: number, shadowSpeed: number): boolean {
    const before = this.pos;
    this.pos += speed;
    if (this.shadow !== null) {
      this.shadow += shadowSpeed;
      if (this.loopActive && this.shadow >= this.loopEnd) this.shadow -= this.loopEnd - this.loopStart;
    }
    if (speed > 0) {
      if (this.rollActive && this.pos >= this.rollStart + this.rollLength) {
        this.pos -= this.rollLength;
        this.startWrapFade(before + speed);
      } else if (this.loopActive && !this.rollActive && this.pos >= this.loopEnd && this.loopEnd > this.loopStart) {
        this.pos = this.loopStart + ((this.pos - this.loopEnd) % (this.loopEnd - this.loopStart));
        this.startWrapFade(before + speed);
      }
    }
    if (this.pos < 0) {
      this.pos = 0;
      if (this.scratching || this.scrubbing) this.velocity = 0;
    }
    return this.pos < this.length;
  }

  private startWrapFade(from: number) {
    this.xfFrom = from;
    this.xfRemain = XFADE;
  }

  private soundTouchHeardPosition(): number {
    const st = this.st;
    const speed = (this.tempo + this.bend) * this.ratio;
    const buffered =
      st.inputBuffer.frameCount + st._intermediateBuffer.frameCount + st.outputBuffer.frameCount * speed;
    let heard = this.pos - buffered;
    if (this.loopActive && heard < this.loopStart) heard += this.loopEnd - this.loopStart;
    return Math.max(0, heard);
  }

  private gateFor(p: number): number {
    if (!this.transOn || this.bpm <= 0) return 1;
    const beat = ((p / this.srcRate - this.firstBeatSec) * this.bpm) / 60;
    const phase = beat / this.transBeats - Math.floor(beat / this.transBeats);
    return phase < 0.5 ? 1 : 0;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const oL = out[0];
    const oR = out[1] ?? out[0];
    const n = oL.length;

    if (this.bend !== 0) {
      this.bend *= Math.exp(-n / (BEND_DECAY_SEC * sampleRate));
      if (Math.abs(this.bend) < 1e-4) this.bend = 0;
    }

    const L = this.left;
    const R = this.right;
    const moving = !!L && (this.playing || this.scratching || this.scrubbing);
    let quantumStart = this.pos;
    let speedNow = 0;

    if (!L || !R || !moving) {
      oL.fill(0);
      if (oR !== oL) oR.fill(0);
    } else {
      const useSoundTouch =
        this.playing &&
        !this.scratching &&
        !this.scrubbing &&
        !this.reverse &&
        this.brakeRemaining === 0 &&
        ((this.masterTempo && Math.abs(this.tempo + this.bend - 1) > 1e-4) || this.keyShift !== 0);

      if (useSoundTouch) {
        if (!this.stActive) {
          this.st.clear();
          this.stActive = true;
        }
        speedNow = (this.tempo + this.bend) * this.ratio;
        this.renderSoundTouch(L, R, oL, oR, n);
        quantumStart = this.soundTouchHeardPosition();
      } else {
        if (this.stActive) this.leaveSoundTouch();
        quantumStart = this.pos;
        speedNow = this.renderVarispeed(L, R, oL, oR, n);
      }
    }

    this.writeClock(quantumStart, moving ? speedNow : 0, moving);
    return true;
  }

  private renderVarispeed(L: Float32Array, R: Float32Array, oL: Float32Array, oR: Float32Array, n: number): number {
    const chase = SCRATCH_CHASE_SEC * sampleRate;
    const playSpeed = (this.tempo + this.bend) * this.ratio;
    let speed = 0;
    for (let i = 0; i < n; i++) {
      if (this.scratching || this.scrubbing) {
        const desired = (this.target - this.pos) / chase;
        this.velocity += (desired - this.velocity) * 0.02;
        this.velocity = Math.max(-16, Math.min(16, this.velocity));
        speed = this.velocity;
      } else if (!this.playing) {
        speed = 0;
      } else {
        let s = playSpeed;
        if (this.brakeRemaining > 0) {
          s *= this.brakeRemaining / this.brakeTotal;
          this.brakeRemaining--;
          if (this.brakeRemaining <= 0) {
            this.brakeRemaining = 0;
            this.playing = false;
            this.post({ type: 'stopped' });
          }
        }
        speed = this.reverse ? -s : s;
      }

      const g = this.transOn ? (this.gate += (this.gateFor(this.pos) - this.gate) * 0.01) : 1;
      let l = this.read(L, this.pos) * g;
      let r = this.read(R, this.pos) * g;
      if (this.xfRemain > 0) {
        const w = this.xfRemain / XFADE;
        l = l * (1 - w) + this.read(L, this.xfFrom) * w;
        r = r * (1 - w) + this.read(R, this.xfFrom) * w;
        this.xfFrom += speed;
        this.xfRemain--;
      }
      oL[i] = l;
      if (oR !== oL) oR[i] = r;

      const shadowSpeed = this.playing ? playSpeed : 0;
      if (!this.advance(speed, shadowSpeed)) {
        this.pos = this.length;
        for (let j = i + 1; j < n; j++) {
          oL[j] = 0;
          if (oR !== oL) oR[j] = 0;
        }
        this.reachEnd();
        break;
      }
    }
    if (this.scrubbing && Math.abs(this.target - this.pos) < 0.5 && Math.abs(this.velocity) < 1e-3) {
      this.scrubbing = false;
      this.velocity = 0;
    }
    return speed;
  }

  private renderSoundTouch(L: Float32Array, R: Float32Array, oL: Float32Array, oR: Float32Array, n: number) {
    const st = this.st;
    const speed = this.tempo + this.bend;
    if (this.masterTempo) {
      st.tempo = speed;
      st.rate = this.ratio;
    } else {
      st.tempo = 1;
      st.rate = speed * this.ratio;
    }
    st.pitchSemitones = this.keyShift;

    let guard = 0;
    let ended = false;
    while (st.outputBuffer.frameCount < n && guard++ < 32 && !ended) {
      const buf = this.stIn;
      for (let j = 0; j < ST_CHUNK; j++) {
        buf[2 * j] = this.read(L, this.pos);
        buf[2 * j + 1] = this.read(R, this.pos);
        if (!this.advance(1, 1)) {
          buf.fill(0, 2 * (j + 1));
          ended = true;
          break;
        }
      }
      st.inputBuffer.putSamples(buf, 0, ST_CHUNK);
      st.process();
    }
    const avail = Math.min(n, st.outputBuffer.frameCount);
    st.outputBuffer.receiveSamples(this.stOut, avail);
    const heard = this.soundTouchHeardPosition();
    const g = this.transOn ? (this.gate += (this.gateFor(heard) - this.gate) * 0.5) : 1;
    for (let i = 0; i < n; i++) {
      const inRange = i < avail;
      oL[i] = inRange ? this.stOut[2 * i] * g : 0;
      if (oR !== oL) oR[i] = inRange ? this.stOut[2 * i + 1] * g : 0;
    }
    if (ended && st.outputBuffer.frameCount === 0) {
      this.pos = this.length;
      this.leaveSoundTouch();
      this.reachEnd();
    }
  }

  private reachEnd() {
    this.playing = false;
    this.scrubbing = false;
    this.velocity = 0;
    if (!this.endedSent) {
      this.endedSent = true;
      this.post({ type: 'ended' });
    }
  }

  private writeClock(position: number, speed: number, moving: boolean) {
    this.seq++;
    const values = this.clock;
    if (values) {
      values[CLOCK.POSITION] = position;
      values[CLOCK.MOVING] = moving ? 1 : 0;
      values[CLOCK.SPEED] = speed;
      values[CLOCK.CONTEXT_TIME] = currentTime;
      values[CLOCK.LENGTH] = this.length;
      values[CLOCK.SAMPLE_RATE] = this.srcRate;
      values[CLOCK.PLAYING] = this.playing ? 1 : 0;
      values[CLOCK.SEQ] = this.seq;
      return;
    }
    if (++this.quanta % FALLBACK_POST_EVERY !== 0) return;
    const v = new Array<number>(CLOCK.SIZE);
    v[CLOCK.POSITION] = position;
    v[CLOCK.MOVING] = moving ? 1 : 0;
    v[CLOCK.SPEED] = speed;
    v[CLOCK.CONTEXT_TIME] = currentTime;
    v[CLOCK.LENGTH] = this.length;
    v[CLOCK.SAMPLE_RATE] = this.srcRate;
    v[CLOCK.PLAYING] = this.playing ? 1 : 0;
    v[CLOCK.SEQ] = this.seq;
    this.post({ type: 'clock', values: v });
  }
}

registerProcessor('shmeejay-deck', DeckProcessor);
