declare module 'butterchurn' {
  interface Visualizer {
    connectAudio(node: AudioNode): void;
    disconnectAudio(node: AudioNode): void;
    loadPreset(preset: unknown, blendTime: number): void;
    setRendererSize(width: number, height: number): void;
    render(): void;
  }
  const butterchurn: {
    createVisualizer(ctx: BaseAudioContext, canvas: HTMLCanvasElement, opts: { width: number; height: number; pixelRatio?: number; textureRatio?: number }): Visualizer;
  };
  export default butterchurn;
}
declare module 'butterchurn-presets/lib/butterchurnPresetsMinimal.min.js' {
  const presets: { getPresets(): Record<string, unknown> };
  export default presets;
}
