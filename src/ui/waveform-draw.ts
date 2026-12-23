// Canvas drawing for the 3-band waveforms (rekordbox-style colors).
import type { Waveform } from '../analysis/analyze';
import type { Phrase } from '../analysis/phrases';
import type { BeatGrid } from '../audio/beats';
import { HOT_CUE_COLORS, HOT_CUE_LETTERS, type HotCue, type MemoryCue } from '../library/types';

export const MEMORY_CUE_COLOR = '#ff3b30';
import type { LoopState } from '../state/shmeejay-state';

export const BAND_COLORS = { low: '#1f6fff', mid: '#ff9a1f', high: '#f2f2f2' };

export interface Marks {
  grid: BeatGrid | null;
  phrases: Phrase[];
  hotCues: (HotCue | null)[];
  memoryCues: MemoryCue[];
  cueSec: number;
  loop: LoopState;
}

/** Scrolling waveform centered on the playhead. */
export function drawScrolling(
  g: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  w: number,
  h: number,
  wave: Waveform | null,
  posSec: number,
  windowSec: number,
  marks: Marks,
  dpr: number,
) {
  g.save();
  g.beginPath();
  g.rect(x0, y0, w, h);
  g.clip();
  g.fillStyle = '#07080a';
  g.fillRect(x0, y0, w, h);
  const secPerPx = windowSec / w;
  const center = x0 + w / 2;
  const mid = y0 + h / 2;
  const tAt = (x: number) => posSec + (x - center) * secPerPx;
  const xAt = (t: number) => center + (t - posSec) / secPerPx;

  // Loop region
  if (marks.loop.inSec !== null) {
    const a = xAt(marks.loop.inSec);
    const b = marks.loop.outSec !== null ? xAt(marks.loop.outSec) : a + 2 * dpr;
    g.fillStyle = marks.loop.active ? 'rgba(255,170,0,0.18)' : 'rgba(255,255,255,0.07)';
    g.fillRect(a, y0, b - a, h);
  }

  if (wave) {
    const bands: [Uint8Array, string, number][] = [
      [wave.low, BAND_COLORS.low, 1],
      [wave.mid, BAND_COLORS.mid, 0.85],
      [wave.high, BAND_COLORS.high, 0.6],
    ];
    const half = h / 2 - 2 * dpr;
    for (const [data, color, scale] of bands) {
      g.fillStyle = color;
      for (let x = x0; x < x0 + w; x += 1) {
        const t = tAt(x);
        if (t < 0) continue;
        const bin = Math.floor(t * wave.binsPerSec);
        if (bin >= data.length) break;
        // Take the peak across bins this pixel covers so nothing is skipped when zoomed out.
        const span = Math.max(1, Math.ceil(secPerPx * wave.binsPerSec));
        let v = 0;
        for (let k = 0; k < span && bin + k < data.length; k++) v = Math.max(v, data[bin + k]);
        const a = (v / 255) * half * scale;
        if (a > 0.5) g.fillRect(x, mid - a, 1, a * 2);
      }
    }
  }

  // Beat grid
  const grid = marks.grid;
  const phraseStarts = new Set(marks.phrases.map((p) => p.beat));
  if (grid && grid.bpm > 0) {
    // Phrase band along the top, colored by section energy.
    const beat = 60 / grid.bpm;
    marks.phrases.forEach((p, i) => {
      const a = xAt(grid.firstBeatSec + p.beat * beat);
      const next = marks.phrases[i + 1];
      const b = next ? xAt(grid.firstBeatSec + next.beat * beat) : x0 + w;
      if (b < x0 || a > x0 + w) return;
      g.fillStyle = phraseColor(p.energy);
      g.fillRect(a, y0, b - a, 3 * dpr);
    });
    const first = Math.floor((tAt(x0) - grid.firstBeatSec) / beat);
    const last = Math.ceil((tAt(x0 + w) - grid.firstBeatSec) / beat);
    for (let k = first; k <= last; k++) {
      const t = grid.firstBeatSec + k * beat;
      if (t < 0) continue;
      const x = Math.round(xAt(t)) + 0.5;
      const barBeat = (((k - grid.downbeat) % 4) + 4) % 4;
      const phrase = phraseStarts.has(k);
      if (phrase) {
        g.fillStyle = 'rgba(255,60,60,0.9)';
        g.fillRect(x - dpr, y0, 2 * dpr, h);
      } else {
        g.fillStyle = barBeat === 0 ? 'rgba(255,80,80,0.7)' : 'rgba(255,255,255,0.28)';
        g.fillRect(x, y0, dpr, barBeat === 0 ? h : 6 * dpr);
        if (barBeat !== 0) g.fillRect(x, y0 + h - 6 * dpr, dpr, 6 * dpr);
      }
    }
  }

  // Memory cues and loops: red marks along the top, as in rekordbox.
  g.fillStyle = MEMORY_CUE_COLOR;
  for (const m of marks.memoryCues) {
    const mx = xAt(m.sec);
    if (m.endSec !== undefined) {
      const ex = xAt(m.endSec);
      if (ex < x0 || mx > x0 + w) continue;
      g.fillRect(mx, y0, Math.max(dpr, ex - mx), 3 * dpr);
    }
    if (mx < x0 - 10 || mx > x0 + w + 10) continue;
    g.beginPath();
    g.moveTo(mx - 5 * dpr, y0);
    g.lineTo(mx + 5 * dpr, y0);
    g.lineTo(mx, y0 + 7 * dpr);
    g.fill();
    g.fillRect(mx, y0, dpr, h * 0.35);
  }

  // Cue point
  const cx = xAt(marks.cueSec);
  g.fillStyle = '#ff7a00';
  g.beginPath();
  g.moveTo(cx - 6 * dpr, y0);
  g.lineTo(cx + 6 * dpr, y0);
  g.lineTo(cx, y0 + 8 * dpr);
  g.fill();

  // Hot cues
  g.font = `bold ${10 * dpr}px system-ui, sans-serif`;
  g.textBaseline = 'top';
  marks.hotCues.forEach((c, i) => {
    if (!c) return;
    const x = xAt(c.sec);
    if (x < x0 - 20 || x > x0 + w + 20) return;
    g.fillStyle = HOT_CUE_COLORS[i];
    g.fillRect(x, y0, dpr, h);
    g.fillRect(x, y0 + h - 14 * dpr, 13 * dpr, 14 * dpr);
    g.fillStyle = '#000';
    g.fillText(HOT_CUE_LETTERS[i], x + 3 * dpr, y0 + h - 12 * dpr);
  });

  // Playhead
  g.fillStyle = '#ffffff';
  g.fillRect(center - dpr, y0, 2 * dpr, h);
  g.restore();
}

/** Section color by energy: blue (calm) through amber to red (peak). */
export function phraseColor(energy: number): string {
  const hue = 210 - Math.max(0, Math.min(1, energy)) * 210;
  return `hsla(${hue}, 85%, 55%, 0.9)`;
}

/** Full-track overview rendered once per track. */
export function renderOverview(
  wave: Waveform,
  w: number,
  h: number,
  phrases: Phrase[] = [],
  grid: BeatGrid | null = null,
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(w));
  c.height = Math.max(1, Math.floor(h));
  const g = c.getContext('2d')!;
  const bins = wave.low.length;
  const per = bins / c.width;
  const bands: [Uint8Array, string, number][] = [
    [wave.low, BAND_COLORS.low, 1],
    [wave.mid, BAND_COLORS.mid, 0.85],
    [wave.high, BAND_COLORS.high, 0.55],
  ];
  for (const [data, color, scale] of bands) {
    g.fillStyle = color;
    for (let x = 0; x < c.width; x++) {
      let v = 0;
      const a = Math.floor(x * per);
      const b = Math.min(bins, Math.floor((x + 1) * per) + 1);
      for (let i = a; i < b; i++) v = Math.max(v, data[i]);
      const hh = (v / 255) * c.height * scale;
      g.fillRect(x, c.height - hh, 1, hh);
    }
  }
  if (grid && grid.bpm > 0 && phrases.length) {
    const duration = bins / wave.binsPerSec;
    const xOf = (beat: number) => ((grid.firstBeatSec + (beat * 60) / grid.bpm) / duration) * c.width;
    phrases.forEach((p, i) => {
      const a = xOf(p.beat);
      const b = i + 1 < phrases.length ? xOf(phrases[i + 1].beat) : c.width;
      g.fillStyle = phraseColor(p.energy);
      g.fillRect(a, 0, Math.max(1, b - a - 1), 3);
    });
  }
  return c;
}
