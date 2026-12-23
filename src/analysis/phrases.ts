// Phrase detection: where the track changes section (intro, build, drop,
// breakdown). Works on per-bar band energies and only places boundaries on
// 4-bar lines from the downbeat, the way dance music is arranged.

export interface Phrase {
  /** Beat-grid index where the phrase starts (beat k sits at firstBeatSec + k * 60 / bpm). */
  beat: number;
  /** Relative energy of the phrase, 0 (quietest) to 1 (loudest). */
  energy: number;
}

/** Bars on each side compared when looking for a change. */
const SIDE_BARS = 4;
/** Minimum change in mean log energy (natural log units) to count as a new section. */
const MIN_NOVELTY = 0.7;

/**
 * @param bands Per-frame energies (e.g. low, mid, high), all the same length.
 * @param frameRate Frames per second of `bands`.
 */
export function detectPhrases(
  bands: Float32Array[],
  frameRate: number,
  bpm: number,
  firstBeatSec: number,
  downbeat: number,
): Phrase[] {
  if (bpm <= 0 || bands.length === 0) return [];
  const frames = bands[0].length;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  // First full bar's start beat index, and how many full bars there are.
  let firstBeat = downbeat;
  while (firstBeatSec + firstBeat * beatSec < 0) firstBeat += 4;
  const start = firstBeatSec + firstBeat * beatSec;
  const bars = Math.floor((frames / frameRate - start) / barSec);
  if (bars < 1) return [];

  // Mean log energy per bar per band, each band referenced to its loud level.
  const feats: number[][] = [];
  const refs = bands.map((b) => {
    let max = 0;
    for (const v of b) if (v > max) max = v;
    return max || 1e-12;
  });
  for (let bar = 0; bar < bars; bar++) {
    const a = Math.floor((start + bar * barSec) * frameRate);
    const z = Math.min(frames, Math.floor((start + (bar + 1) * barSec) * frameRate));
    feats.push(
      bands.map((b, i) => {
        let s = 0;
        for (let f = a; f < z; f++) s += b[f];
        return Math.log(1e-4 + s / Math.max(1, z - a) / refs[i]);
      }),
    );
  }

  const mean = (from: number, to: number) => {
    const m = new Array(bands.length).fill(0);
    for (let b = from; b < to; b++) for (let i = 0; i < m.length; i++) m[i] += feats[b][i] / (to - from);
    return m as number[];
  };
  const novelty = new Float64Array(bars);
  for (let bar = 2; bar <= bars - 2; bar++) {
    const before = mean(Math.max(0, bar - SIDE_BARS), bar);
    const after = mean(bar, Math.min(bars, bar + SIDE_BARS));
    novelty[bar] = Math.sqrt(before.reduce((acc, v, i) => acc + (v - after[i]) ** 2, 0) / before.length);
  }

  const starts = [0];
  for (let bar = 4; bar < bars - 1; bar += 4) {
    if (novelty[bar] < MIN_NOVELTY) continue;
    // Strongest change within two bars either side, so a fill doesn't win over the real boundary.
    if (novelty[bar - 4] > novelty[bar] || (bar + 4 < bars && novelty[bar + 4] > novelty[bar])) continue;
    starts.push(bar);
  }

  const levels = starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : bars;
    const m = mean(s, end);
    return m.reduce((a, v) => a + v, 0) / m.length;
  });
  const lo = Math.min(...levels);
  const hi = Math.max(...levels);
  return starts.map((bar, i) => ({
    beat: firstBeat + bar * 4,
    energy: hi - lo > 0.3 ? (levels[i] - lo) / (hi - lo) : 0.5,
  }));
}

/** Beats since the start of the current phrase, for the room's beat feed. */
export function phraseBeat(phrases: Phrase[], beat: number): number {
  let startBeat = phrases.length ? phrases[0].beat : 0;
  for (const p of phrases) if (p.beat <= beat) startBeat = p.beat;
  return beat - startBeat;
}
