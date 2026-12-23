// Master true-peak limiter at -1 dBTP: the last stage before the speakers and
// (in later phases) the broadcast encoder. Reports gain reduction 10x a second.
import { TruePeakLimiter } from '../true-peak';

class LimiterProcessor extends AudioWorkletProcessor {
  private limiter = new TruePeakLimiter(sampleRate, 2, -1);
  private count = 0;
  private readonly reportEvery = Math.round(sampleRate / 10);

  constructor() {
    super();
    this.port.postMessage({ latency: this.limiter.latency / sampleRate });
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const out = outputs[0];
    const n = out[0].length;
    for (let c = 0; c < 2; c++) {
      const src = input?.[c] ?? input?.[0];
      if (src) out[c].set(src);
      else out[c].fill(0);
    }
    this.limiter.process([out[0], out[1]]);
    this.count += n;
    if (this.count >= this.reportEvery) {
      this.count = 0;
      const g = this.limiter.minGain;
      this.limiter.minGain = 1;
      this.port.postMessage({ reductionDb: g < 1 ? -20 * Math.log10(g) : 0 });
    }
    return true;
  }
}

registerProcessor('shmeejay-limiter', LimiterProcessor);
