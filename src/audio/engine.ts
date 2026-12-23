// The audio engine: two deck players, the mixer graph, Beat FX, sampler, master
// chain, and headphone cue. The engine owns time; the store owns settings.
import deckWorkletUrl from './worklets/deck-processor.ts?worker&url';
import loudnessWorkletUrl from './worklets/loudness-processor.ts?worker&url';
import limiterWorkletUrl from './worklets/limiter-processor.ts?worker&url';
import { DeckPlayer, heardContextTime } from './deck-player';
import { BeatFx, BEAT_VALUES } from './beat-fx';
import { Sampler } from './sampler';
import {
  channelFaderGain,
  crossfaderGains,
  dbToGain,
  eqDb,
  filterCutoffs,
  headphoneMixGains,
  knobBipolar,
  tempoMultiplier,
  trimGain,
  type BeatGrid,
} from './beats';
import type { DeckId } from '../controls/registry';
import { useStore, getState, update, deckAnalysis, type ShmeeJayState, type FxChannel, type LiveId } from '../state/shmeejay-state';

/** How far Talk pulls the music down, dB. */
const TALK_DUCK_DB = -14;

export class ChannelStrip {
  readonly trim: GainNode;
  readonly low: BiquadFilterNode;
  readonly mid: BiquadFilterNode;
  readonly high: BiquadFilterNode;
  readonly lowpass: BiquadFilterNode;
  readonly highpass: BiquadFilterNode;
  readonly insertIn: GainNode;
  readonly insertOut: GainNode;
  readonly echoSend: GainNode;
  readonly echoDelay: DelayNode;
  readonly fader: GainNode;
  readonly xfade: GainNode;
  readonly cue: GainNode;
  readonly meter: AnalyserNode;

  constructor(ctx: AudioContext, source: AudioNode, masterSum: AudioNode, cueBus: AudioNode) {
    this.trim = ctx.createGain();
    this.low = ctx.createBiquadFilter();
    this.low.type = 'lowshelf';
    this.low.frequency.value = 150;
    this.mid = ctx.createBiquadFilter();
    this.mid.type = 'peaking';
    this.mid.frequency.value = 1000;
    this.mid.Q.value = 0.6;
    this.high = ctx.createBiquadFilter();
    this.high.type = 'highshelf';
    this.high.frequency.value = 5000;
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.Q.value = 1.4;
    this.highpass = ctx.createBiquadFilter();
    this.highpass.type = 'highpass';
    this.highpass.Q.value = 1.4;
    this.insertIn = ctx.createGain();
    this.insertOut = ctx.createGain();
    this.echoSend = ctx.createGain();
    this.echoSend.gain.value = 0;
    this.echoDelay = ctx.createDelay(2);
    const echoFb = ctx.createGain();
    echoFb.gain.value = 0.45;
    this.fader = ctx.createGain();
    this.xfade = ctx.createGain();
    this.cue = ctx.createGain();
    this.cue.gain.value = 0;
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 1024;

    source.connect(this.trim);
    this.trim.connect(this.low).connect(this.mid).connect(this.high).connect(this.lowpass).connect(this.highpass);
    this.highpass.connect(this.insertIn);
    this.insertIn.connect(this.insertOut);
    this.insertOut.connect(this.fader);
    this.insertOut.connect(this.echoSend).connect(this.echoDelay);
    this.echoDelay.connect(echoFb).connect(this.echoDelay);
    this.echoDelay.connect(this.fader);
    this.insertOut.connect(this.cue).connect(cueBus);
    this.insertOut.connect(this.meter);
    this.fader.connect(this.xfade).connect(masterSum);
  }
}

export interface Engine {
  ctx: AudioContext;
  decks: Record<DeckId, DeckPlayer>;
  channels: Record<DeckId, ChannelStrip>;
  /** Live input strips; feed them with connectLive. */
  live: Record<LiveId, ChannelStrip>;
  connectLive(id: LiveId, stream: MediaStream | null): void;
  sampler: Sampler;
  beatFx: BeatFx;
  master: AnalyserNode;
  /** Music level after Talk ducking (1 = not ducked). */
  duck: GainNode;
  /** The master after the limiter, as a stream for the room broadcast. */
  broadcast: MediaStream;
  setSpeakerDevice(id: string): Promise<void>;
  setHeadphoneDevice(id: string): Promise<void>;
  enableMic(): Promise<void>;
  heardTime(): number;
}

let engine: Engine | null = null;
let starting: Promise<Engine> | null = null;

export function getEngine(): Engine | null {
  return engine;
}

/** Create the engine. Must be called from a user gesture so audio can start. */
export function startEngine(): Promise<Engine> {
  if (engine) return Promise.resolve(engine);
  starting ??= buildEngine().then((e) => (engine = e));
  return starting;
}

async function buildEngine(): Promise<Engine> {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  await ctx.resume();
  await ctx.audioWorklet.addModule(deckWorkletUrl);
  await ctx.audioWorklet.addModule(loudnessWorkletUrl);
  await ctx.audioWorklet.addModule(limiterWorkletUrl);

  // Music (decks, live inputs, sampler) is ducked by Talk; the mic joins after the duck.
  const musicBus = ctx.createGain();
  const duck = ctx.createGain();
  const masterSum = ctx.createGain();
  musicBus.connect(duck).connect(masterSum);
  const masterInsIn = ctx.createGain();
  const masterInsOut = ctx.createGain();
  const masterLevel = ctx.createGain();
  const limiter = new AudioWorkletNode(ctx, 'shmeejay-limiter', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });
  limiter.port.onmessage = (e: MessageEvent<{ reductionDb?: number }>) => {
    const r = e.data.reductionDb;
    if (r === undefined) return;
    lastReduction = r;
  };
  let lastReduction = 0;
  const masterOut = ctx.createGain();
  const masterAnalyser = ctx.createAnalyser();
  masterAnalyser.fftSize = 2048;
  masterSum.connect(masterInsIn).connect(masterInsOut).connect(masterLevel).connect(limiter).connect(masterOut);
  masterOut.connect(masterAnalyser);
  const broadcastDest = ctx.createMediaStreamDestination();
  broadcastDest.channelCount = 2;
  masterOut.connect(broadcastDest);

  const loudness = new AudioWorkletNode(ctx, 'shmeejay-loudness', { numberOfOutputs: 0 });
  masterOut.connect(loudness);
  loudness.port.onmessage = (e) => {
    update((s) => {
      s.ui.meter = { ...e.data, reductionDb: lastReduction };
    });
  };

  // Headphones: cue bus and master, mixed by HEADPHONES MIX.
  const cueBus = ctx.createGain();
  const hpCue = ctx.createGain();
  const hpMaster = ctx.createGain();
  const hpLevel = ctx.createGain();
  cueBus.connect(hpCue).connect(hpLevel);
  masterOut.connect(hpMaster).connect(hpLevel);
  // MASTER CUE puts the master on the cue side too.
  const masterCue = ctx.createGain();
  masterCue.gain.value = 0;
  masterOut.connect(masterCue).connect(cueBus);

  // Split cue: mono cue in the left ear, mono master in the right.
  const splitMerger = ctx.createChannelMerger(2);
  const cueMono = ctx.createGain();
  cueMono.channelCount = 1;
  cueMono.channelCountMode = 'explicit';
  cueMono.channelInterpretation = 'speakers';
  const masterMono = ctx.createGain();
  masterMono.channelCount = 1;
  masterMono.channelCountMode = 'explicit';
  masterMono.channelInterpretation = 'speakers';
  const splitLevel = ctx.createGain();
  cueBus.connect(cueMono).connect(splitMerger, 0, 0);
  masterOut.connect(masterMono).connect(splitMerger, 0, 1);
  splitMerger.connect(splitLevel);

  // Headphones on their own device go through a media element, which can pick an output.
  const hpStream = ctx.createMediaStreamDestination();
  hpLevel.connect(hpStream);
  const hpElement = new Audio();
  hpElement.srcObject = hpStream.stream;

  const sampler = new Sampler(ctx);
  await sampler.init();
  sampler.output.connect(musicBus);

  const beatFx = new BeatFx(ctx);
  const decks = { 1: new DeckPlayer(ctx), 2: new DeckPlayer(ctx) } as Record<DeckId, DeckPlayer>;
  const channels = {
    1: new ChannelStrip(ctx, decks[1].node, musicBus, cueBus),
    2: new ChannelStrip(ctx, decks[2].node, musicBus, cueBus),
  } as Record<DeckId, ChannelStrip>;
  const liveIn = { 1: ctx.createGain(), 2: ctx.createGain() } as Record<LiveId, GainNode>;
  const live = {
    1: new ChannelStrip(ctx, liveIn[1], musicBus, cueBus),
    2: new ChannelStrip(ctx, liveIn[2], musicBus, cueBus),
  } as Record<LiveId, ChannelStrip>;
  const liveSources: Partial<Record<LiveId, MediaStreamAudioSourceNode>> = {};

  let micGain: GainNode | null = null;
  let fxChannel: FxChannel | null = null;

  const routeFx = (ch: FxChannel) => {
    if (ch === fxChannel) return;
    const points: Record<FxChannel, [GainNode, GainNode]> = {
      '1': [channels[1].insertIn, channels[1].insertOut],
      '2': [channels[2].insertIn, channels[2].insertOut],
      master: [masterInsIn, masterInsOut],
    };
    if (fxChannel) {
      const [i, o] = points[fxChannel];
      i.disconnect(beatFx.input);
      beatFx.output.disconnect(o);
      i.connect(o);
    }
    const [i, o] = points[ch];
    i.disconnect(o);
    i.connect(beatFx.input);
    beatFx.output.connect(o);
    fxChannel = ch;
  };

  // The speakers: muted while a sync-lane video plays, so the room hears the
  // video and the DJ keeps cueing in the headphones.
  const speakerGain = ctx.createGain();
  masterOut.connect(speakerGain);
  let splitOn: boolean | null = null;
  const routeOutput = (split: boolean) => {
    if (split === splitOn) return;
    if (splitOn !== null) (splitOn ? splitLevel : speakerGain).disconnect(ctx.destination);
    (split ? splitLevel : speakerGain).connect(ctx.destination);
    splitOn = split;
  };

  const heardTime = () => heardContextTime(ctx);

  const e: Engine = {
    ctx,
    decks,
    channels,
    live,
    connectLive(id: LiveId, stream: MediaStream | null) {
      liveSources[id]?.disconnect();
      liveSources[id] = undefined;
      if (stream && stream.getAudioTracks().length) {
        const src = ctx.createMediaStreamSource(stream);
        src.connect(liveIn[id]);
        liveSources[id] = src;
      }
    },
    sampler,
    beatFx,
    master: masterAnalyser,
    duck,
    broadcast: broadcastDest.stream,
    heardTime,
    async setSpeakerDevice(id: string) {
      const c = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (c.setSinkId) await c.setSinkId(id);
    },
    async setHeadphoneDevice(id: string) {
      const el = hpElement as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (!id) {
        hpElement.pause();
        return;
      }
      if (el.setSinkId) await el.setSinkId(id);
      await hpElement.play();
    },
    async enableMic() {
      if (micGain) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      micGain = ctx.createGain();
      ctx.createMediaStreamSource(stream).connect(micGain).connect(masterSum);
      apply(getState());
    },
  };

  /** Push mixer settings from the store into the graph. */
  const applyTalk = (on: boolean) => duck.gain.setTargetAtTime(on ? dbToGain(TALK_DUCK_DB) : 1, ctx.currentTime, 0.06);
  const apply = (s: ShmeeJayState) => {
    const t = ctx.currentTime;
    const smooth = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, 0.008);
    const [xa, xb] = crossfaderGains(s.mixer.crossfader);
    for (const d of [1, 2] as const) {
      const ch = s.mixer.ch[d];
      const strip = channels[d];
      smooth(strip.trim.gain, trimGain(ch.trim));
      let lowDb = eqDb(ch.low);
      if (s.mixer.smartFader) {
        const away = d === 1 ? s.mixer.crossfader - 0.5 : 0.5 - s.mixer.crossfader;
        lowDb -= 26 * Math.max(0, Math.min(1, away * 2));
      }
      smooth(strip.low.gain, lowDb);
      smooth(strip.mid.gain, eqDb(ch.mid));
      smooth(strip.high.gain, eqDb(ch.hi));
      const f = filterCutoffs(ch.cfx);
      smooth(strip.lowpass.frequency, f.lowpassHz);
      smooth(strip.highpass.frequency, f.highpassHz);
      smooth(strip.echoSend.gain, s.mixer.smartCfx ? Math.abs(knobBipolar(ch.cfx)) * 0.6 : 0);
      smooth(strip.fader.gain, channelFaderGain(ch.fader));
      smooth(strip.xfade.gain, d === 1 ? xa : xb);
      smooth(strip.cue.gain, ch.cue ? 1 : 0);
      const bpm = deckBpm(s, d);
      smooth(strip.echoDelay.delayTime, bpm > 0 ? Math.min(1.9, (60 / bpm) * 0.75) : 0.375);
    }
    for (const n of [1, 2] as const) {
      const l = s.mixer.live[n];
      const strip = live[n];
      smooth(strip.trim.gain, trimGain(l.trim));
      smooth(strip.low.gain, eqDb(l.low));
      smooth(strip.mid.gain, eqDb(l.mid));
      smooth(strip.high.gain, eqDb(l.hi));
      const f = filterCutoffs(l.filter);
      smooth(strip.lowpass.frequency, f.lowpassHz);
      smooth(strip.highpass.frequency, f.highpassHz);
      smooth(strip.echoSend.gain, 0);
      smooth(strip.fader.gain, channelFaderGain(l.fader));
      smooth(strip.xfade.gain, l.assign === 'A' ? xa : l.assign === 'B' ? xb : 1);
      smooth(strip.cue.gain, l.cue ? 1 : 0);
    }
    applyTalk(s.mixer.talk);
    // Nothing cued: the headphones hear the master.
    const anyCue = s.mixer.ch[1].cue || s.mixer.ch[2].cue || s.mixer.live[1].cue || s.mixer.live[2].cue || s.mixer.masterCue;
    smooth(masterCue.gain, s.mixer.masterCue ? 1 : 0);
    const hp = headphoneMixGains(anyCue ? s.mixer.hpMix : 1);
    smooth(hpCue.gain, hp.cue);
    smooth(hpMaster.gain, hp.master);
    const hpVol = s.mixer.hpLevel ** 2;
    smooth(hpLevel.gain, hpVol);
    smooth(splitLevel.gain, hpVol);
    smooth(masterLevel.gain, dbToGain((s.mixer.masterLevel - 0.75) * 40));
    if (micGain) smooth(micGain.gain, Math.max(s.mixer.micLevel ** 2 * 2, s.mixer.talk ? 1 : 0));
    routeOutput(s.mixer.splitCue);
    speakerGain.gain.setTargetAtTime(s.room.sync ? 0 : 1, ctx.currentTime, 0.25);
    routeFx(s.beatFx.channel);
    beatFx.configure({
      kind: s.beatFx.kind,
      beats: BEAT_VALUES[s.beatFx.beatIndex],
      bpm: masterBpm(s),
      level: s.beatFx.levelDepth,
      on: s.beatFx.on,
    });
  };

  beatFx.setBeatSource(() => nextMasterBeat(e));
  useStore.subscribe((s) => [s.mixer, s.beatFx, s.decks, s.analysis, s.room.sync] as const, () => apply(getState()), {
    equalityFn: (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4],
  });
  apply(getState());
  return e;
}

/** Effective BPM of a deck (track BPM times its tempo), or 0 when unknown. */
export function deckBpm(s: ShmeeJayState, d: DeckId): number {
  const a = deckAnalysis(s, d);
  if (!a || a.bpm <= 0) return 0;
  return a.bpm * effectiveTempo(s, d);
}

export function effectiveTempo(s: ShmeeJayState, d: DeckId): number {
  const deck = s.decks[d];
  return deck.sync ? deck.syncTempo : tempoMultiplier(deck.tempoSlider, deck.tempoRange);
}

/** The master deck: the one marked MASTER, else whichever is playing, else deck 1. */
export function masterDeck(s: ShmeeJayState): DeckId {
  if (s.decks[1].isMaster) return 1;
  if (s.decks[2].isMaster) return 2;
  if (s.decks[2].playing && !s.decks[1].playing) return 2;
  return 1;
}

export function masterBpm(s: ShmeeJayState): number {
  return deckBpm(s, masterDeck(s)) || deckBpm(s, masterDeck(s) === 1 ? 2 : 1) || 120;
}

export function deckGrid(s: ShmeeJayState, d: DeckId): BeatGrid | null {
  const a = deckAnalysis(s, d);
  return a && a.bpm > 0 ? { bpm: a.bpm, firstBeatSec: a.firstBeatSec, downbeat: a.downbeat } : null;
}

/** AudioContext time of the master deck's next beat (now, if it isn't playing). */
function nextMasterBeat(e: Engine): number {
  const s = getState();
  const d = masterDeck(s);
  const grid = deckGrid(s, d);
  const pos = e.decks[d].position();
  const now = e.ctx.currentTime;
  if (!grid || !pos.moving || pos.speed <= 0) return now;
  const beat = ((pos.sec - grid.firstBeatSec) * grid.bpm) / 60;
  const toNext = ((Math.ceil(beat) - beat) * 60) / grid.bpm / pos.speed;
  const latency = now - e.heardTime();
  return now + Math.max(0, toNext - latency);
}
