// The DJ's side of the visuals: the room scene, Auto mode (next scene on
// phrase boundaries and track changes), the preview's audio source, and the
// projector window for an external display.
import { getEngine } from '../audio/engine';
import { beatFrame, deckNow, liveDeck } from '../room/beat-feed';
import { stampScene } from '../room/dj-room';
import { getState, update, toast, useStore } from '../state/shmeejay-state';
import { PhraseWatcher, type BeatPosition } from './inputs';
import { runVisuals, type VisualSource, type VisualsHandle } from './loop';
import {
  autoAdvance, lyricsLook, sanitizeScene, withLyricsLayer, type LyricPos, type OverlayType, type PaletteName, type VisualScene,
} from './scene';
import { djShownLyrics } from '../lyrics/dj-lyrics';
import { LyricsOverlay } from '../lyrics/overlay';

/** Auto mode waits at least this long between changes. */
const AUTO_MIN_GAP_MS = 4000;

let milkdropNames: string[] = [];

function loadMilkdropNames() {
  if (milkdropNames.length) return;
  void import('./milkdrop').then((m) => (milkdropNames = m.MILKDROP_PRESETS)).catch(() => {});
}

const SAVED_SCENE = 'shmeejay.visuals.scene';

/** Change the room scene: a new version, owned by this DJ. */
export function changeScene(fn: (s: VisualScene) => VisualScene): void {
  stampScene(fn);
  const next = getState().visuals.scene;
  if (next.layers.some((l) => l.type === 'generator' && l.kind === 'milkdrop')) loadMilkdropNames();
}

let lastAuto = 0;

export function nextScene(): void {
  lastAuto = Date.now();
  changeScene((s) => autoAdvance(s, milkdropNames));
}

export function setPalette(palette: PaletteName): void {
  changeScene((s) => ({ ...s, palette }));
}

export function setLocked(locked: boolean): void {
  changeScene((s) => ({ ...s, locked }));
}

/** Mirrors the room setting that lets listeners change the scene for everyone. */
export function setOpen(open: boolean): void {
  if (getState().visuals.scene.open !== open) changeScene((s) => ({ ...s, open }));
}

export function setOverlay(type: OverlayType, visible: boolean): void {
  changeScene((s) => ({ ...s, layers: withLyricsLayer(s.layers).map((l) => (l.type === type ? { ...l, opacity: visible ? 1 : 0 } : l)) }));
}

/** Where the room's lyrics sit and how big they are (listeners can change it for themselves). */
export function setLyricsPlacement(p: { pos?: LyricPos; size?: number }): void {
  changeScene((s) => ({ ...s, layers: withLyricsLayer(s.layers).map((l) => (l.type === 'lyrics' ? { ...l, ...p } : l)) }));
}

// ---- Inputs from the DJ's own master ----

let analyser: AnalyserNode | null = null;

function djAnalyser(): AnalyserNode | null {
  const e = getEngine();
  if (!e) return null;
  if (!analyser || analyser.context !== e.ctx) {
    analyser = e.ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.5;
    e.master.connect(analyser);
  }
  return analyser;
}

/** The beat as the DJ hears it now (deck positions are already "as heard"). */
export function djBeat(): BeatPosition | null {
  const e = getEngine();
  if (!e) return null;
  const f = beatFrame(getState(), deckNow(e), 0, [0, 0, 0], 0);
  return f.bpm > 0 ? f : null;
}

export const djSource: VisualSource = {
  scene: () => getState().visuals.scene,
  beat: djBeat,
  analyser: djAnalyser,
  audio: () => {
    const e = getEngine();
    return e ? { ctx: e.ctx, node: e.master } : null;
  },
};

// ---- Auto mode ----

const phrases = new PhraseWatcher();
let lastTrack = '';

function autoTick() {
  const s = getState();
  const e = getEngine();
  if (!e) return;
  const phrase = phrases.update(djBeat());
  const live = liveDeck(s, deckNow(e));
  const track = live ? `${live}:${s.decks[live].trackId}` : '';
  const trackChanged = !!track && !!lastTrack && track !== lastTrack;
  if (track) lastTrack = track;
  if (!s.visuals.scene.auto || s.visuals.scene.blackout) return;
  if ((phrase || trackChanged) && Date.now() - lastAuto >= AUTO_MIN_GAP_MS) nextScene();
}

let autoTimer = 0;

/** Starts Auto mode and restores the last scene this DJ used. */
export function installVisuals(): () => void {
  let saved: VisualScene | null = null;
  try {
    saved = sanitizeScene(JSON.parse(localStorage.getItem(SAVED_SCENE) ?? 'null'));
  } catch {
    // ignore a damaged entry
  }
  if (saved) update((s) => void (s.visuals.scene = { ...saved, blackout: false }));
  const unsub = useStore.subscribe(
    (s) => s.visuals.scene,
    (scene) => localStorage.setItem(SAVED_SCENE, JSON.stringify(scene)),
  );
  autoTimer = window.setInterval(autoTick, 50);
  return () => {
    window.clearInterval(autoTimer);
    unsub();
  };
}

// ---- Projector window ----

let projector: { win: Window; handle: VisualsHandle | null; lyrics: LyricsOverlay } | null = null;

export function projectorHandle(): VisualsHandle | null {
  return projector?.handle ?? null;
}

export function openProjector(): void {
  if (projector && !projector.win.closed) {
    projector.win.focus();
    return;
  }
  const win = window.open('', 'shmeejay-projector', 'popup,width=1280,height=720');
  if (!win) {
    toast('The projector window was blocked. Allow pop-ups for ShmeeJay.');
    return;
  }
  const doc = win.document;
  doc.title = 'ShmeeJay visuals';
  doc.body.innerHTML = '';
  doc.body.style.cssText = 'margin:0;background:#000;overflow:hidden;cursor:none';
  const canvas = doc.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100vw;height:100vh';
  const hint = doc.createElement('div');
  hint.textContent = 'Drag this window to the projector, then click for full screen.';
  hint.style.cssText =
    'position:fixed;left:50%;top:24px;translate:-50% 0;font:14px system-ui;color:#fff;background:#000a;padding:8px 14px;border-radius:8px;transition:opacity 1s';
  const lyricsHost = doc.createElement('div');
  lyricsHost.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  doc.body.append(canvas, lyricsHost, hint);
  const lyrics = new LyricsOverlay(lyricsHost, djShownLyrics, () => lyricsLook(getState().visuals.scene)).start();
  win.setTimeout(() => (hint.style.opacity = '0'), 6000);
  doc.addEventListener('click', () => void doc.documentElement.requestFullscreen?.().catch(() => {}));
  const handle = runVisuals(canvas, djSource, { flashLimiter: getState().visuals.flashLimiter, batterySaver: false });
  if (!handle) {
    lyrics.stop();
    win.close();
    toast('This browser can’t draw the visuals (WebGL2 is off).');
    return;
  }
  projector = { win, handle, lyrics };
  update((s) => void (s.visuals.projectorOpen = true));
  const closed = () => {
    if (!projector || projector.win !== win) return;
    projector.handle?.stop();
    projector.lyrics.stop();
    projector = null;
    window.clearInterval(poll);
    update((s) => void (s.visuals.projectorOpen = false));
  };
  win.addEventListener('pagehide', closed);
  const poll = window.setInterval(() => win.closed && closed(), 1000);
}

export function closeProjector(): void {
  projector?.win.close();
}

/** The flash limiter for this computer's screens. */
export function setFlashLimiter(on: boolean): void {
  update((s) => void (s.visuals.flashLimiter = on));
  projector?.handle?.setOptions({ flashLimiter: on });
}
