// Runs a renderer on a canvas: each animation frame reads the analyser, turns
// it and the beat position into inputs, and draws the scene. Works for a
// canvas in another window too (the projector), using that window's frames.
import { InputTracker, type BeatPosition, type TrackerOutput } from './inputs';
import { VisualRenderer, type RendererOptions } from './renderer';
import type { VisualScene } from './scene';

export interface VisualSource {
  scene(): VisualScene;
  /** Beat position of the audio heard right now, if there is a tempo. */
  beat(): BeatPosition | null;
  analyser(): AnalyserNode | null;
  audio(): { ctx: BaseAudioContext; node: AudioNode } | null;
  onFrame?(inputs: TrackerOutput): void;
}

export interface VisualsHandle {
  renderer: VisualRenderer;
  setOptions(o: Partial<RendererOptions>): void;
  stop(): void;
}

export function runVisuals(canvas: HTMLCanvasElement, source: VisualSource, opts: Omit<RendererOptions, 'audio'>): VisualsHandle | null {
  if (!VisualRenderer.supported()) return null;
  let renderer: VisualRenderer;
  try {
    renderer = new VisualRenderer(canvas, { ...opts, audio: source.audio() ?? undefined });
  } catch {
    return null;
  }
  const tracker = new InputTracker();
  const win = canvas.ownerDocument.defaultView ?? window;
  let raf = 0;
  let spectrum: Uint8Array<ArrayBuffer> | null = null;
  let wave: Float32Array<ArrayBuffer> | null = null;
  let audioNode: AudioNode | null = null;
  let failed = false;
  const frame = () => {
    raf = win.requestAnimationFrame(frame);
    // One clock for every window: this page's.
    const now = performance.now();
    const a = source.analyser();
    if (a) {
      if (spectrum?.length !== a.frequencyBinCount) spectrum = new Uint8Array(a.frequencyBinCount);
      if (wave?.length !== a.fftSize) wave = new Float32Array(a.fftSize);
      a.getByteFrequencyData(spectrum);
      a.getFloatTimeDomainData(wave);
    }
    const audio = source.audio();
    if (audio && audio.node !== audioNode) {
      audioNode = audio.node;
      renderer.setOptions({ audio });
    }
    const inputs = tracker.update(now, a ? spectrum : null, a?.context.sampleRate ?? 48000, source.beat());
    try {
      source.onFrame?.(inputs);
      renderer.render({ scene: source.scene(), inputs, wave: a ? wave : null, spectrum: a ? spectrum : null, nowMs: now });
    } catch (err) {
      if (!failed) console.warn('Visuals frame failed', err);
      failed = true;
    }
  };
  raf = win.requestAnimationFrame(frame);
  return {
    renderer,
    setOptions: (o) => renderer.setOptions(o),
    stop() {
      win.cancelAnimationFrame(raf);
      renderer.dispose();
    },
  };
}
