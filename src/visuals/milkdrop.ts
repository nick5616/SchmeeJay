// MilkDrop presets through Butterchurn (MIT), loaded only when a scene uses
// them. Butterchurn draws into its own canvas from its own analysis of the
// audio; the renderer then uses that canvas as a layer, so the flash limiter
// still governs what is shown.
import butterchurn from 'butterchurn';
import presetPack from 'butterchurn-presets/lib/butterchurnPresetsMinimal.min.js';

const presets = presetPack.getPresets();
/** Preset names, sorted, so every device has the same list. */
export const MILKDROP_PRESETS = Object.keys(presets).sort((a, b) => a.localeCompare(b));

export interface MilkdropLayer {
  canvas: HTMLCanvasElement;
  setPreset(name: string): void;
  render(): void;
  resize(w: number, h: number): void;
  connect(ctx: BaseAudioContext, node: AudioNode): void;
  dispose(): void;
}

export async function createMilkdrop(ctx: BaseAudioContext, node: AudioNode, w: number, h: number): Promise<MilkdropLayer> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const viz = butterchurn.createVisualizer(ctx, canvas, { width: w, height: h, pixelRatio: 1, textureRatio: 1 });
  let source = node;
  viz.connectAudio(source);
  let current: string | null = null;
  return {
    canvas,
    setPreset(name) {
      const pick = name && presets[name] ? name : MILKDROP_PRESETS[0];
      if (pick === current) return;
      viz.loadPreset(presets[pick], current === null ? 0 : 2.0);
      current = pick;
    },
    render: () => viz.render(),
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
      viz.setRendererSize(width, height);
    },
    connect(_ctx, n) {
      if (n === source) return;
      viz.disconnectAudio(source);
      source = n;
      viz.connectAudio(source);
    },
    dispose() {
      try {
        viz.disconnectAudio(source);
      } catch {
        // already disconnected
      }
    },
  };
}
