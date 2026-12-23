// Builds the room's beat feed from the DJ's decks: which deck is live, its
// tempo and beat/bar/phrase phase, and the master's band energies.
import { beatAt, channelFaderGain, crossfaderGains } from '../audio/beats';
import { deckBpm, deckGrid, type Engine } from '../audio/engine';
import { phraseBeat } from '../analysis/phrases';
import { deckAnalysis, type ShmeeJayState } from '../state/shmeejay-state';
import type { BeatFrame } from './protocol';

export interface DeckNow {
  sec: number;
  moving: boolean;
}

/** Where each deck's playhead is, as heard. */
export function deckNow(e: Engine): Record<1 | 2, DeckNow> {
  const p1 = e.decks[1].position();
  const p2 = e.decks[2].position();
  return { 1: { sec: p1.sec, moving: p1.moving }, 2: { sec: p2.sec, moving: p2.moving } };
}

/** How much of each deck the room hears (0..1), judged by channel faders and crossfader. */
export function deckWeights(s: ShmeeJayState, decks: Record<1 | 2, DeckNow>): Record<1 | 2, number> {
  const [xa, xb] = crossfaderGains(s.mixer.crossfader);
  const weight = (d: 1 | 2) =>
    decks[d].moving && s.decks[d].status === 'ready' ? channelFaderGain(s.mixer.ch[d].fader) * (d === 1 ? xa : xb) : 0;
  return { 1: weight(1), 2: weight(2) };
}

/** How much of a live input the room hears (0..1). */
export function liveWeight(s: ShmeeJayState, n: 1 | 2): number {
  const l = s.mixer.live[n];
  if (l.status !== 'on' || l.source.kind === 'none') return 0;
  const [xa, xb] = crossfaderGains(s.mixer.crossfader);
  return channelFaderGain(l.fader) * (l.assign === 'A' ? xa : l.assign === 'B' ? xb : 1);
}

/** The deck the room hears most of, judged by channel faders and crossfader. */
export function liveDeck(s: ShmeeJayState, decks: Record<1 | 2, DeckNow>): 1 | 2 | null {
  const w = deckWeights(s, decks);
  if (w[1] <= 0.001 && w[2] <= 0.001) return null;
  return w[1] >= w[2] ? 1 : 2;
}

export function beatFrame(
  s: ShmeeJayState,
  decks: Record<1 | 2, DeckNow>,
  at: number,
  energy: [number, number, number],
  upMs: number,
): BeatFrame {
  const live = liveDeck(s, decks);
  const frame: BeatFrame = {
    at,
    bpm: 0,
    beatPhase: 0,
    barPhase: 0,
    phraseBeat: 0,
    liveDeck: live,
    crossfader: s.mixer.crossfader,
    energy,
    upMs,
  };
  if (!live) return frame;
  const grid = deckGrid(s, live);
  if (!grid) return frame;
  const beat = beatAt(decks[live].sec, grid);
  const fromDownbeat = beat - grid.downbeat;
  frame.bpm = deckBpm(s, live);
  frame.beatPhase = beat - Math.floor(beat);
  frame.barPhase = (((fromDownbeat % 4) + 4) % 4) / 4;
  frame.phraseBeat = phraseBeat(deckAnalysis(s, live)?.phrases ?? [], beat);
  return frame;
}

export { bandEnergy } from '../visuals/inputs';
