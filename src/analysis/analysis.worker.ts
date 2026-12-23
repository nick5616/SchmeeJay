/// <reference lib="webworker" />
import { analyze } from './analyze';

self.onmessage = (e: MessageEvent<{ id: string; mono: Float32Array; sampleRate: number }>) => {
  const { id, mono, sampleRate } = e.data;
  try {
    const result = analyze(mono, sampleRate);
    const w = result.waveform;
    (self as unknown as Worker).postMessage({ id, result }, [w.low.buffer, w.mid.buffer, w.high.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
