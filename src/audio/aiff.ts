// AIFF / AIFF-C decoder. Browsers other than Safari don't decode AIFF, and it is
// common in DJ libraries, so ShmeeJay parses uncompressed AIFF itself.

export interface PcmAudio {
  sampleRate: number;
  channels: Float32Array[];
}

export function isAiff(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 12) return false;
  const v = new DataView(bytes);
  const form = tag(v, 0);
  const kind = tag(v, 8);
  return form === 'FORM' && (kind === 'AIFF' || kind === 'AIFC');
}

function tag(v: DataView, at: number): string {
  return String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
}

/** IEEE 754 80-bit extended float, big-endian. */
function readExtended(v: DataView, at: number): number {
  const expon = ((v.getUint8(at) & 0x7f) << 8) | v.getUint8(at + 1);
  const sign = v.getUint8(at) & 0x80 ? -1 : 1;
  const hi = v.getUint32(at + 2);
  const lo = v.getUint32(at + 6);
  if (expon === 0 && hi === 0 && lo === 0) return 0;
  const mant = hi * 2 ** -31 + lo * 2 ** -63;
  return sign * mant * 2 ** (expon - 16383);
}

export function decodeAiff(bytes: ArrayBuffer): PcmAudio {
  if (!isAiff(bytes)) throw new Error('Not an AIFF file');
  const v = new DataView(bytes);
  const isAifc = tag(v, 8) === 'AIFC';
  let channels = 0;
  let frames = 0;
  let bits = 0;
  let sampleRate = 0;
  let compression = 'NONE';
  let dataStart = -1;

  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = tag(v, at);
    const size = v.getUint32(at + 4);
    const body = at + 8;
    if (id === 'COMM') {
      channels = v.getInt16(body);
      frames = v.getUint32(body + 2);
      bits = v.getInt16(body + 6);
      sampleRate = readExtended(v, body + 8);
      if (isAifc && size >= 22) compression = tag(v, body + 18);
    } else if (id === 'SSND') {
      dataStart = body + 8 + v.getUint32(body);
    }
    at = body + size + (size % 2);
  }
  if (!channels || !sampleRate || dataStart < 0) throw new Error('AIFF is missing COMM or SSND');

  const little = compression === 'sowt';
  const float = compression === 'fl32' || compression === 'FL32';
  if (!['NONE', 'sowt', 'fl32', 'FL32'].includes(compression)) {
    throw new Error(`Compressed AIFF-C (${compression}) is not supported`);
  }
  const bytesPer = float ? 4 : Math.ceil(bits / 8);
  const available = Math.floor((bytes.byteLength - dataStart) / (bytesPer * channels));
  frames = Math.min(frames, available);
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  const scale = 1 / 2 ** (bytesPer * 8 - 1);

  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const p = dataStart + (f * channels + c) * bytesPer;
      let s: number;
      if (float) s = v.getFloat32(p, false);
      else if (bytesPer === 1) s = v.getInt8(p) * scale;
      else if (bytesPer === 2) s = v.getInt16(p, little) * scale;
      else if (bytesPer === 3) {
        const b0 = v.getUint8(p), b1 = v.getUint8(p + 1), b2 = v.getUint8(p + 2);
        let x = little ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
        if (x & 0x800000) x -= 0x1000000;
        s = x * scale;
      } else s = v.getInt32(p, little) * scale;
      out[c][f] = s;
    }
  }
  return { sampleRate, channels: out };
}
