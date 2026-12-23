// Fallback decoder: ffmpeg compiled to WebAssembly, for files the browser
// can't decode (WMA, ALAC, APE, WavPack, AC-3, DSD, ...). About 31 MB, so it
// loads only the first time it's needed. @ffmpeg/core is GPL-2.0-or-later.
import { FFmpeg } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import type { PcmAudio } from './aiff';
import { toast } from '../state/shmeejay-state';

let loading: Promise<FFmpeg> | null = null;

function load(): Promise<FFmpeg> {
  loading ??= (async () => {
    toast('Loading the decoder for this format (first time only, about 30 MB)…');
    const ff = new FFmpeg();
    await ff.load({ coreURL, wasmURL });
    return ff;
  })().catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

let queue: Promise<unknown> = Promise.resolve();

/** Decode any format ffmpeg knows to stereo float PCM at `sampleRate`. */
export function decodeWithFfmpeg(bytes: ArrayBuffer, sampleRate: number): Promise<PcmAudio> {
  // One ffmpeg instance, one file at a time.
  const job = queue.then(async () => {
    const ff = await load();
    const input = 'input.bin';
    const output = 'output.f32';
    await ff.writeFile(input, new Uint8Array(bytes.slice(0)));
    try {
      const code = await ff.exec(['-i', input, '-vn', '-ac', '2', '-ar', String(sampleRate), '-f', 'f32le', output]);
      if (code !== 0) throw new Error('ffmpeg could not decode this file.');
      const raw = (await ff.readFile(output)) as Uint8Array;
      const interleaved = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 8) * 2);
      const n = interleaved.length / 2;
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        L[i] = interleaved[2 * i];
        R[i] = interleaved[2 * i + 1];
      }
      if (n === 0) throw new Error('The file has no audio.');
      return { sampleRate, channels: [L, R] } satisfies PcmAudio;
    } finally {
      await ff.deleteFile(input).catch(() => {});
      await ff.deleteFile(output).catch(() => {});
    }
  });
  queue = job.catch(() => {});
  return job;
}
