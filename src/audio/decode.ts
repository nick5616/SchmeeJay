import { decodeAiff, isAiff, type PcmAudio } from './aiff';

/**
 * Decode audio bytes. The browser handles MP3, AAC/M4A, WAV, FLAC, and
 * OGG/Opus; AIFF is parsed here; anything else goes to ffmpeg.wasm.
 */
export async function decodeBytes(ctx: BaseAudioContext, bytes: ArrayBuffer): Promise<PcmAudio> {
  if (isAiff(bytes)) {
    try {
      return decodeAiff(bytes);
    } catch {
      /* unusual AIFF variant: let ffmpeg try */
    }
  } else {
    try {
      const buf = await ctx.decodeAudioData(bytes.slice(0));
      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) channels.push(buf.getChannelData(c));
      return { sampleRate: buf.sampleRate, channels };
    } catch {
      /* not a format the browser knows */
    }
  }
  const { decodeWithFfmpeg } = await import('./ffmpeg-decode');
  try {
    return await decodeWithFfmpeg(bytes, ctx.sampleRate);
  } catch (err) {
    throw new Error(`Could not decode this file (${(err as Error).message})`);
  }
}

/** Mono mix for analysis, halved in rate above 32 kHz to save memory. */
export function monoForAnalysis(pcm: PcmAudio): { mono: Float32Array; sampleRate: number } {
  const [L, R = L] = pcm.channels;
  if (pcm.sampleRate > 32000) {
    const n = Math.floor(L.length / 2);
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = (L[2 * i] + L[2 * i + 1] + R[2 * i] + R[2 * i + 1]) * 0.25;
    return { mono, sampleRate: pcm.sampleRate / 2 };
  }
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) mono[i] = (L[i] + R[i]) * 0.5;
  return { mono, sampleRate: pcm.sampleRate };
}
