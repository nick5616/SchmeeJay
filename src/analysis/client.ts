// Runs analysis in a worker, caches it in IndexedDB, and publishes it to the store.
import { ANALYSIS_VERSION, type TrackAnalysis } from './analyze';
import { camelot, keyName } from './key';
import { loadAnalysis, saveAnalysis, saveTrack } from '../library/db';
import { getState, update } from '../state/shmeejay-state';
import { monoForAnalysis } from '../audio/decode';
import type { PcmAudio } from '../audio/aiff';

let worker: Worker | null = null;
const waiting = new Map<string, (r: TrackAnalysis | null) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: string; result?: TrackAnalysis; error?: string }>) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      done?.(e.data.result ?? null);
    };
  }
  return worker;
}

/** Cached analysis, if present. */
export async function cachedAnalysis(id: string): Promise<TrackAnalysis | null> {
  const mem = getState().analysis[id];
  if (mem && typeof mem === 'object') return mem;
  const a = await loadAnalysis(id);
  if (a && a.version === ANALYSIS_VERSION) {
    publish(id, a);
    return a;
  }
  return null;
}

/** Analyze a decoded track unless it is cached. Resolves when done. */
export async function ensureAnalysis(id: string, pcm: PcmAudio): Promise<TrackAnalysis | null> {
  const cached = await cachedAnalysis(id);
  if (cached) return cached;
  if (getState().analysis[id] === 'pending') {
    return new Promise((resolve) => {
      const prev = waiting.get(id);
      waiting.set(id, (r) => {
        prev?.(r);
        resolve(r);
      });
    });
  }
  update((s) => {
    s.analysis[id] = 'pending';
  });
  const { mono, sampleRate } = monoForAnalysis(pcm);
  const result = await new Promise<TrackAnalysis | null>((resolve) => {
    waiting.set(id, resolve);
    getWorker().postMessage({ id, mono, sampleRate }, [mono.buffer]);
  });
  if (!result) {
    update((s) => {
      s.analysis[id] = 'failed';
    });
    return null;
  }
  await saveAnalysis(id, result);
  publish(id, result);
  return result;
}

function publish(id: string, a: TrackAnalysis) {
  update((s) => {
    s.analysis[id] = a;
    const t = s.library.tracks[id];
    if (t) {
      t.durationSec = a.durationSec;
      if (a.bpm > 0) t.bpm = a.bpm;
      // A key from the file's tags (set by other DJ software) wins over detection.
      if (!t.key && a.key) t.key = `${keyName(a.key)} · ${camelot(a.key)}`;
    }
  });
  const t = getState().library.tracks[id];
  if (t) void saveTrack(t);
}
