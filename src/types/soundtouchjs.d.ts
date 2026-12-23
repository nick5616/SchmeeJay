// Minimal types for the parts of soundtouchjs ShmeeJay uses.
declare module 'soundtouchjs' {
  export class FifoSampleBuffer {
    readonly frameCount: number;
    putSamples(samples: Float32Array, position?: number, numFrames?: number): void;
    receiveSamples(output: Float32Array, numFrames?: number): void;
    clear(): void;
  }
  export class SoundTouch {
    rate: number;
    tempo: number;
    pitch: number;
    pitchSemitones: number;
    readonly inputBuffer: FifoSampleBuffer;
    readonly outputBuffer: FifoSampleBuffer;
    /** Internal buffer between the transposer and the stretcher. */
    readonly _intermediateBuffer: FifoSampleBuffer;
    process(): void;
    clear(): void;
  }
}
