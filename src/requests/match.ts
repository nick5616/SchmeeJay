// Matching songs by name: a request against the DJ's library, and what's
// playing against the approved requests. Titles are compared loosely
// ("Song (Original Mix) [feat. X]" is "song"); durations must agree when both
// are known.

export interface SongLike {
  title: string;
  artist: string;
  durationMs?: number;
  isrc?: string;
}

/** Lowercase, no accents, no bracketed versions or "feat." credits, no punctuation. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Each credited artist, normalized ("A & B feat. C" is a, b, c). */
function artistsOf(s: string): string[] {
  return s
    .split(/\s*(?:,|&|\bx\b|\band\b|\bvs\.?|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)
    .map(normalize)
    .filter(Boolean);
}

/** True when two songs are the same recording, as far as names and lengths tell. */
export function sameSong(a: SongLike, b: SongLike): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase();
  if (!a.title || !b.title || normalize(a.title) !== normalize(b.title)) return false;
  const aa = artistsOf(a.artist);
  const ba = artistsOf(b.artist);
  if (aa.length && ba.length && !aa.some((x) => ba.includes(x))) return false;
  if (a.durationMs && b.durationMs && Math.abs(a.durationMs - b.durationMs) > 8000) return false;
  return true;
}

export interface LibraryEntry extends SongLike {
  id: string;
}

/** Library tracks for what a listener typed: every word must appear in the title or artist. */
export function searchLibrary<T extends LibraryEntry>(tracks: T[], text: string, limit = 3): T[] {
  const words = normalize(text).split(' ').filter((w) => w.length > 1);
  if (!words.length) return [];
  const scored: { t: T; score: number }[] = [];
  for (const t of tracks) {
    const title = normalize(t.title);
    const hay = `${title} ${normalize(t.artist)}`;
    if (!words.every((w) => hay.includes(w))) continue;
    // Whole-title matches first, then title-word matches.
    const score = (title === normalize(text) ? 10 : 0) + words.filter((w) => title.includes(w)).length;
    scored.push({ t, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.t);
}

/** The library track that is this song, if any. */
export function findInLibrary<T extends LibraryEntry>(tracks: T[], song: SongLike): T | undefined {
  return tracks.find((t) => sameSong(t, song));
}
