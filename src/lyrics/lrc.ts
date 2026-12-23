// LRC lyrics: parsing, and finding the line and word at a track position.
// Pure, so it's unit-tested (lrc.test.ts). Times are milliseconds into the track.

export interface LyricWord {
  t: number;
  text: string;
}

export interface LyricLine {
  t: number;
  text: string;
  /** Word timing, from enhanced LRC (`<mm:ss.xx>word`). */
  words?: LyricWord[];
}

/** Lyrics for one song, as the DJ app sends them to the room. */
export interface LyricDoc {
  /** Hash of the content, so the same lyrics are sent once. */
  id: string;
  title: string;
  artist: string;
  /** Lines have times. Plain lyrics (no times) aren't shown in the room. */
  synced: boolean;
  lines: LyricLine[];
  source: 'own' | 'lrclib';
}

const TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const META = /^\[([a-z]+):(.*)\]\s*$/i;

function ms(min: string, sec: string, frac: string | undefined): number {
  const f = frac ? Number(frac.padEnd(3, '0').slice(0, 3)) : 0;
  return Number(min) * 60000 + Number(sec) * 1000 + f;
}

/** Words of an enhanced-LRC line body, or null when it has no word times. */
function parseWords(body: string, lineT: number, offset: number): { text: string; words: LyricWord[] | null } {
  WORD.lastIndex = 0;
  if (!WORD.test(body)) return { text: body.trim(), words: null };
  // Text before the first tag starts with the line; each tag times the text after it.
  const segments: { t: number; text: string }[] = [];
  let t = lineT;
  let pos = 0;
  let m: RegExpExecArray | null;
  WORD.lastIndex = 0;
  while ((m = WORD.exec(body))) {
    segments.push({ t, text: body.slice(pos, m.index) });
    t = Math.max(0, ms(m[1], m[2], m[3]) - offset);
    pos = WORD.lastIndex;
  }
  segments.push({ t, text: body.slice(pos) });
  const words: LyricWord[] = [];
  for (const seg of segments) {
    for (const w of seg.text.split(/(?<=\s)/)) {
      if (w.trim()) words.push({ t: seg.t, text: w });
      else if (words.length) words[words.length - 1].text += w;
    }
  }
  if (!words.length) return { text: '', words: null };
  words[0].text = words[0].text.trimStart();
  words[words.length - 1].text = words[words.length - 1].text.trimEnd();
  return { text: words.map((w) => w.text).join(''), words };
}

/** Parses LRC: `[mm:ss.xx]` line times (several per line allowed), `[offset:±ms]`, word times. */
export function parseLrc(text: string): { lines: LyricLine[]; synced: boolean } {
  const lines: LyricLine[] = [];
  const plain: string[] = [];
  let offset = 0;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const meta = META.exec(line);
    if (meta && !/^\d/.test(meta[1])) {
      // LRC's offset: positive shows the lyrics earlier.
      if (meta[1].toLowerCase() === 'offset') offset = Number(meta[2].trim()) || 0;
      continue;
    }
    TAG.lastIndex = 0;
    const times: number[] = [];
    let m: RegExpExecArray | null;
    let end = 0;
    while ((m = TAG.exec(line)) && m.index === end) {
      times.push(ms(m[1], m[2], m[3]));
      end = TAG.lastIndex;
    }
    if (!times.length) {
      plain.push(line);
      continue;
    }
    const body = line.slice(end);
    for (const t0 of times) {
      const t = Math.max(0, t0 - offset);
      const { text: words, words: timed } = parseWords(body, t, offset);
      lines.push(timed ? { t, text: words, words: timed } : { t, text: words });
    }
  }
  if (!lines.length) return { lines: plain.map((t) => ({ t: 0, text: t })), synced: false };
  lines.sort((a, b) => a.t - b.t);
  return { lines, synced: true };
}

/** Index of the line sung at `pos` ms: the last one that started, or -1 before the first. */
export function lineAt(lines: readonly LyricLine[], pos: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * How far through a line's words `pos` is: the index of the word being sung
 * and how far through it (0..1). Lines without word times return null.
 */
export function wordAt(line: LyricLine, nextT: number | undefined, pos: number): { index: number; progress: number } | null {
  const w = line.words;
  if (!w?.length) return null;
  let index = -1;
  for (let i = 0; i < w.length; i++) if (w[i].t <= pos) index = i;
  if (index < 0) return { index: -1, progress: 0 };
  // A word lasts until the next one, capped so a long gap doesn't stretch the last word.
  const end = Math.min(w[index + 1]?.t ?? nextT ?? w[index].t + 1000, w[index].t + 1500);
  const progress = end > w[index].t ? Math.min(1, (pos - w[index].t) / (end - w[index].t)) : 1;
  return { index, progress };
}

/** A short stable id for some lyrics (FNV-1a over the text). */
export function lyricsId(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + text.length.toString(36);
}

/** Lyrics as a doc to send: synced LRC wins over plain text. */
export function makeDoc(text: string, meta: { title: string; artist: string; source: LyricDoc['source'] }): LyricDoc | null {
  const { lines, synced } = parseLrc(text);
  if (!lines.length) return null;
  return { id: lyricsId(text), ...meta, synced, lines: lines.slice(0, 600).map((l) => ({ ...l, text: l.text.slice(0, 200) })) };
}

/** A doc from the network, checked field by field. */
export function sanitizeDoc(x: unknown): LyricDoc | null {
  if (!x || typeof x !== 'object') return null;
  const d = x as Partial<LyricDoc>;
  if (typeof d.id !== 'string' || !/^[a-z0-9]{1,20}$/.test(d.id) || !Array.isArray(d.lines)) return null;
  const lines: LyricLine[] = [];
  for (const raw of d.lines.slice(0, 600) as Partial<LyricLine>[]) {
    if (!raw || typeof raw.t !== 'number' || !Number.isFinite(raw.t) || typeof raw.text !== 'string') continue;
    const line: LyricLine = { t: Math.max(0, raw.t), text: raw.text.slice(0, 200) };
    if (Array.isArray(raw.words)) {
      const words = (raw.words as Partial<LyricWord>[])
        .filter((w) => w && typeof w.t === 'number' && Number.isFinite(w.t) && typeof w.text === 'string')
        .slice(0, 60)
        .map((w) => ({ t: Math.max(0, w.t!), text: w.text!.slice(0, 60) }));
      if (words.length) line.words = words;
    }
    lines.push(line);
  }
  return {
    id: d.id,
    title: typeof d.title === 'string' ? d.title.slice(0, 200) : '',
    artist: typeof d.artist === 'string' ? d.artist.slice(0, 200) : '',
    synced: d.synced === true,
    lines,
    source: d.source === 'own' ? 'own' : 'lrclib',
  };
}

/** "Artist - Title" as the DJ types it for a live input; no dash: all title. */
export function splitTitle(text: string): { title: string; artist: string } {
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text.trim());
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: text.trim(), artist: '' };
}
