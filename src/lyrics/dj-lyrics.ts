// The DJ's side of lyrics: find lyrics for each source (a deck's track, a live
// input's typed title, the sync-lane video), keep each source's offset, put
// every audible source's lyric position in the beat feed, and send the lyrics
// themselves to the room.
//
// Timing: a deck's lyrics follow the deck's playhead from the audio clock, so
// loops and beat jumps move them too. A live input counts from when the DJ
// started it (no recognition yet). A video follows its player's own time.
import { effectiveTempo, getEngine } from '../audio/engine';
import { roomApi, type LyricsAnswer, type LyricsQuery } from '../room/api';
import { deckNow, deckWeights, liveWeight } from '../room/beat-feed';
import { djContext, djSend } from '../room/dj-room';
import type { LyricRef, RoomMessage } from '../room/protocol';
import { syncLane } from '../requests/dj-requests';
import {
  LYRIC_SLOTS, deckTrack, getState, toast, update, useStore, type LyricSlot, type LyricSlotId, type ShmeeJayState,
} from '../state/shmeejay-state';
import { makeDoc, splitTitle, type LyricDoc } from './lrc';
export { splitTitle };
import { shownLyrics, type ShownLyrics } from './pick';

const OFFSETS = 'shmeejay.lyricOffsets';
const docs = new Map<string, LyricDoc>();

export function lyricDoc(id: string | undefined): LyricDoc | undefined {
  return id ? docs.get(id) : undefined;
}

// ---- Offsets, saved per track and per video ----

function savedOffsets(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(OFFSETS) ?? '{}') as Record<string, number>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function offsetKey(id: LyricSlotId, key: string): string | null {
  if (!key) return null;
  if (id === 'deck1' || id === 'deck2') return `track:${key}`;
  if (id === 'video') return `video:${key}`;
  return null;
}

function setSlot(id: LyricSlotId, fn: (slot: LyricSlot) => unknown) {
  update((s) => {
    fn(s.lyrics.slots[id]);
  });
}

export function setOffset(id: LyricSlotId, offsetMs: number): void {
  const slot = getState().lyrics.slots[id];
  const ms = Math.round(Math.max(-600000, Math.min(600000, offsetMs)));
  setSlot(id, (sl) => void (sl.offsetMs = ms));
  const k = offsetKey(id, slot.key);
  if (k) {
    const all = savedOffsets();
    if (ms) all[k] = ms;
    else delete all[k];
    localStorage.setItem(OFFSETS, JSON.stringify(all));
  }
  if (id === 'video') sendSyncLyrics();
}

export function nudge(id: LyricSlotId, deltaMs: number): void {
  setOffset(id, getState().lyrics.slots[id].offsetMs + deltaMs);
}

// ---- Finding lyrics ----

/** What a slot should have lyrics for right now. */
function wanted(s: ShmeeJayState, id: LyricSlotId): { key: string; own?: string; query?: LyricsQuery; title: string; artist: string } | null {
  if (id === 'deck1' || id === 'deck2') {
    const t = deckTrack(s, id === 'deck1' ? 1 : 2);
    if (!t) return null;
    return {
      key: t.id,
      own: t.lyricsLrc,
      title: t.title,
      artist: t.artist,
      query: {
        title: t.title,
        artist: t.artist,
        album: t.album,
        durationMs: t.durationSec ? Math.round(t.durationSec * 1000) : undefined,
        isrc: t.isrc,
      },
    };
  }
  if (id === 'live1' || id === 'live2') {
    const text = s.mixer.live[id === 'live1' ? 1 : 2].title.trim();
    if (!text) return null;
    const { title, artist } = splitTitle(text);
    return { key: text, title, artist, query: artist ? { title, artist } : { q: text } };
  }
  const cue = s.room.sync;
  if (!cue) return null;
  const q = s.room.requests.find((x) => x.id === cue.requestId);
  const song = q?.song;
  return {
    key: `${cue.kind}:${cue.mediaId}`,
    title: song?.title ?? cue.title ?? '',
    artist: song?.artist ?? '',
    query: song?.artist ? { title: song.title, artist: song.artist, durationMs: song.durationMs, isrc: song.isrc } : { q: cue.title ?? '' },
  };
}

function wantedKey(s: ShmeeJayState, id: LyricSlotId): string {
  const w = wanted(s, id);
  return w ? `${w.key}|${w.own ? 'own' : ''}` : '';
}

function fromAnswer(a: LyricsAnswer, meta: { title: string; artist: string }): { doc: LyricDoc | null; status: LyricSlot['status'] } {
  if (!a.found) return { doc: null, status: 'missing' };
  if (a.synced) {
    const doc = makeDoc(a.synced, { ...meta, source: 'lrclib' });
    if (doc?.synced) return { doc, status: 'synced' };
  }
  if (a.plain) return { doc: makeDoc(a.plain, { ...meta, source: 'lrclib' }), status: 'plain' };
  return { doc: null, status: 'missing' };
}

/** Find lyrics for a slot: the DJ's own LRC first, then LRCLIB through the room server. */
export async function loadSlot(id: LyricSlotId, force = false): Promise<void> {
  const s = getState();
  const w = wanted(s, id);
  const key = wantedKey(s, id);
  const slot = s.lyrics.slots[id];
  if (!w) {
    setSlot(id, (sl) => Object.assign(sl, { key: '', status: 'none', docId: undefined, source: undefined, title: undefined, artist: undefined, offsetMs: 0, error: undefined, startedAt: null }));
    if (id === 'video') sendSyncLyrics();
    return;
  }
  if (!force && loadedFor.get(id) === key) return;
  loadedFor.set(id, key);
  const k = offsetKey(id, w.key);
  const sameKey = slot.key === w.key;
  setSlot(id, (sl) =>
    Object.assign(sl, {
      key: w.key,
      title: w.title,
      artist: w.artist,
      status: 'loading',
      error: undefined,
      offsetMs: k ? (savedOffsets()[k] ?? 0) : sameKey ? sl.offsetMs : 0,
      startedAt: sameKey ? sl.startedAt : null,
    }),
  );
  const meta = { title: w.title, artist: w.artist };
  if (w.own) {
    const doc = makeDoc(w.own, { ...meta, source: 'own' });
    finish(id, key, doc, doc ? (doc.synced ? 'synced' : 'plain') : 'missing');
    return;
  }
  const { saved } = djContext();
  if (!saved || getState().room.status !== 'open') {
    finish(id, key, null, 'noroom');
    return;
  }
  try {
    const a = await roomApi.lyrics(saved.slug, saved.hostSecret, w.query ?? { q: w.key });
    const { doc, status } = fromAnswer(a, meta);
    finish(id, key, doc, status);
  } catch (err) {
    finish(id, key, null, 'error', (err as Error).message);
  }
}

const loadedFor = new Map<LyricSlotId, string>();

function finish(id: LyricSlotId, key: string, doc: LyricDoc | null, status: LyricSlot['status'], error?: string) {
  // The deck got another track while this was loading.
  if (wantedKey(getState(), id) !== key) return;
  if (doc) docs.set(doc.id, doc);
  setSlot(id, (sl) => {
    sl.status = status;
    sl.docId = doc?.id;
    sl.source = doc?.source;
    sl.error = error;
  });
  if (id === 'video') sendSyncLyrics();
}

// ---- Positions ----

const DECK_OF: Partial<Record<LyricSlotId, 1 | 2>> = { deck1: 1, deck2: 2 };
const LIVE_OF: Partial<Record<LyricSlotId, 1 | 2>> = { live1: 1, live2: 2 };

/** Where a source is in its song now (as the DJ hears it), before the offset; null when unknown. */
export function rawPosition(id: LyricSlotId): number | null {
  const e = getEngine();
  const d = DECK_OF[id];
  if (d) return e ? e.decks[d].position().sec * 1000 : null;
  const n = LIVE_OF[id];
  if (n) {
    const at = getState().lyrics.slots[id].startedAt;
    return e && at != null ? (e.heardTime() - at) * 1000 : null;
  }
  const t = syncLane()?.playerTime();
  return t == null ? null : t * 1000;
}

/** Where a source is in its lyrics now: position plus offset. */
export function lyricPosition(id: LyricSlotId): number | null {
  const raw = rawPosition(id);
  return raw === null ? null : raw + getState().lyrics.slots[id].offsetMs;
}

/** Live input: the song starts now (or this line is being sung now). */
export function startLive(id: 'live1' | 'live2', atMs = 0): void {
  const e = getEngine();
  if (!e) return;
  setSlot(id, (sl) => {
    sl.startedAt = e.heardTime();
    sl.offsetMs = Math.round(atMs);
  });
}

/** Re-sync: the DJ hears this line being sung right now. */
export function lineIsNow(id: LyricSlotId, lineMs: number): void {
  if (LIVE_OF[id] && getState().lyrics.slots[id].startedAt == null) {
    startLive(id as 'live1' | 'live2', lineMs);
    return;
  }
  const raw = rawPosition(id);
  if (raw === null) {
    toast('Start the source first.');
    return;
  }
  setOffset(id, lineMs - raw);
}

/** Lyric refs for a beat frame: every audible deck and live input with synced lyrics. */
export function lyricRefs(s: ShmeeJayState = getState()): LyricRef[] {
  const e = getEngine();
  if (!e) return [];
  const out: LyricRef[] = [];
  const decks = deckNow(e);
  const w = deckWeights(s, decks);
  for (const d of [1, 2] as const) {
    const slot = s.lyrics.slots[d === 1 ? 'deck1' : 'deck2'];
    if (slot.status !== 'synced' || !slot.docId || w[d] <= 0.01) continue;
    out.push({ id: slot.docId, ms: Math.round(decks[d].sec * 1000 + slot.offsetMs), rate: decks[d].moving ? effectiveTempo(s, d) : 0, w: round2(w[d]) });
  }
  for (const n of [1, 2] as const) {
    const id = n === 1 ? 'live1' : 'live2';
    const slot = s.lyrics.slots[id];
    const wl = liveWeight(s, n);
    if (slot.status !== 'synced' || !slot.docId || slot.startedAt == null || wl <= 0.01) continue;
    out.push({ id: slot.docId, ms: Math.round((e.heardTime() - slot.startedAt) * 1000 + slot.offsetMs), rate: 1, w: round2(wl) });
  }
  return out;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** What the DJ's own screens show: the video's lyrics, or the audible sources'. */
export function djShownLyrics(): ShownLyrics[] {
  const s = getState();
  if (s.room.sync) {
    const slot = s.lyrics.slots.video;
    const doc = lyricDoc(slot.docId);
    const pos = lyricPosition('video');
    return doc?.synced && pos !== null ? [{ doc, pos }] : [];
  }
  return shownLyrics(lyricRefs(s), 0, (id) => docs.get(id));
}

/** The source the panel follows: the one chosen, or the loudest with lyrics. */
export function focusSlot(s: ShmeeJayState): LyricSlotId | null {
  if (s.lyrics.focus) return s.lyrics.focus;
  if (s.room.sync && s.lyrics.slots.video.docId) return 'video';
  const e = getEngine();
  if (e) {
    const w = deckWeights(s, deckNow(e));
    const best = ([1, 2] as const).filter((d) => s.lyrics.slots[d === 1 ? 'deck1' : 'deck2'].docId).sort((a, b) => w[b] - w[a])[0];
    if (best && w[best] > 0.01) return best === 1 ? 'deck1' : 'deck2';
  }
  return LYRIC_SLOTS.find((id) => s.lyrics.slots[id].docId) ?? null;
}

// ---- Sending lyrics to the room ----

/** Who already has each doc. */
const sentTo = new Map<string, Set<string>>();

function sendDoc(doc: LyricDoc, identities: string[]) {
  const { lk } = djContext();
  if (!lk || lk.state !== 'connected' || !identities.length) return;
  const m: RoomMessage = { type: 'lyrics', doc };
  void lk.localParticipant.sendText(JSON.stringify(m), { topic: 'lyrics', destinationIdentities: identities }).catch(() => {
    // Let the next frame try again.
    for (const i of identities) sentTo.get(doc.id)?.delete(i);
  });
}

/** Make sure everyone in the room has these docs (called with each beat frame's refs). */
export function ensureSent(ids: Iterable<string>): void {
  const { lk } = djContext();
  if (!lk) return;
  const everyone = [...lk.remoteParticipants.keys()];
  for (const id of ids) {
    const doc = docs.get(id);
    if (!doc) continue;
    let have = sentTo.get(id);
    if (!have) sentTo.set(id, (have = new Set()));
    const missing = everyone.filter((p) => !have.has(p));
    if (!missing.length) continue;
    missing.forEach((p) => have.add(p));
    sendDoc(doc, missing);
  }
}

/** A new room connection: nobody has anything yet. */
export function resetSent(): void {
  sentTo.clear();
}

/** The sync-lane video's lyrics: the doc, then which doc and offset. */
export function sendSyncLyrics(to?: string[]): void {
  const { lk } = djContext();
  if (!lk) return;
  const s = getState();
  const slot = s.lyrics.slots.video;
  const doc = s.room.sync && slot.status === 'synced' ? lyricDoc(slot.docId) : undefined;
  if (doc) ensureSent([doc.id]);
  djSend({ type: 'syncLyrics', id: doc?.id ?? null, offsetMs: slot.offsetMs }, { reliable: true, to });
}

/** Starts watching decks, live inputs, and the sync lane for lyrics to find. */
export function installLyrics(): () => void {
  const unsubs = LYRIC_SLOTS.map((id) =>
    useStore.subscribe(
      (s) => wantedKey(s, id),
      () => void loadSlot(id),
    ),
  );
  // Lookups wait for a room: try again when one opens.
  unsubs.push(
    useStore.subscribe(
      (s) => s.room.status,
      (status) => {
        if (status !== 'open') return;
        resetSent();
        for (const id of LYRIC_SLOTS) {
          const st = getState().lyrics.slots[id].status;
          if (st === 'noroom' || st === 'error') void loadSlot(id, true);
        }
      },
    ),
  );
  for (const id of LYRIC_SLOTS) void loadSlot(id);
  return () => unsubs.forEach((u) => u());
}
