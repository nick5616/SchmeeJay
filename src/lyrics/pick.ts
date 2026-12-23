// Which lyrics to show: the louder source in the master, judged by faders and
// crossfader, and both stacked while a blend has them close. Pure (pick.test.ts).
import type { LyricRef } from '../room/protocol';
import type { LyricDoc } from './lrc';

/** A second source shows too while it's at least this share of the loudest. */
export const CLOSE = 0.6;
/** Quieter than this isn't "playing" for lyrics. */
const AUDIBLE = 0.05;

export interface ShownLyrics {
  doc: LyricDoc;
  /** Position in the lyrics now, ms. */
  pos: number;
}

/** Lyric refs from the network, checked (at most four). */
export function sanitizeRefs(x: unknown): LyricRef[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const out = (x as Partial<LyricRef>[])
    .filter((r) => r && typeof r.id === 'string' && r.id.length <= 20 && ok(r.ms) && ok(r.rate) && ok(r.w))
    .slice(0, 4)
    .map((r) => ({ id: r.id!, ms: r.ms!, rate: Math.max(0, Math.min(4, r.rate!)), w: Math.max(0, Math.min(1, r.w!)) }));
  return out.length ? out : undefined;
}

/** The loudest source, plus the next one while it's close; same lyrics count once. */
export function pickRefs(refs: readonly LyricRef[]): LyricRef[] {
  const loud = refs.filter((r) => r.w > AUDIBLE).sort((a, b) => b.w - a.w);
  const out: LyricRef[] = [];
  for (const r of loud) {
    if (out.some((o) => o.id === r.id)) continue;
    if (out.length && r.w < out[0].w * CLOSE) break;
    out.push(r);
    if (out.length === 2) break;
  }
  // A stable order, so two stacked songs don't swap places as the faders cross.
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Where a source is in its lyrics `elapsedMs` after its ref was taken. */
export function refPosition(ref: LyricRef, elapsedMs: number): number {
  return ref.ms + ref.rate * elapsedMs;
}

/** The lyrics to show from a frame's refs, for those docs this device has (synced only). */
export function shownLyrics(refs: readonly LyricRef[], elapsedMs: number, doc: (id: string) => LyricDoc | undefined): ShownLyrics[] {
  const out: ShownLyrics[] = [];
  for (const r of pickRefs(refs)) {
    const d = doc(r.id);
    if (d?.synced) out.push({ doc: d, pos: refPosition(r, elapsedMs) });
  }
  return out;
}
