import type { Track } from "./types";

export const PCM_RATE = 16000;
export const FRAME_SAMPLES = 2048;

export type CapturedFrame = { track: Track; pcm: Uint8Array };

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function floatToS16le(input: Float32Array): Uint8Array {
  const len = input.length;
  const out = new Uint8Array(len * 2);
  if (LITTLE_ENDIAN) {
    const view = new Int16Array(out.buffer);
    for (let i = 0; i < len; i += 1) {
      const s = input[i];
      const clamped = s > 1 ? 1 : s < -1 ? -1 : s === s ? s : 0;
      view[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
    return out;
  }
  const view = new DataView(out.buffer);
  for (let i = 0; i < len; i += 1) {
    const clamped = Math.max(-1, Math.min(1, input[i] ?? 0));
    view.setInt16(i * 2, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
  }
  return out;
}

export function resampleFloat(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate <= 0 || toRate <= 0 || input.length === 0 || fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(length);
  const last = input.length - 1;
  for (let i = 0; i < length; i += 1) {
    const src = i * ratio;
    const idx = src | 0;
    const a = input[idx];
    const b = idx < last ? input[idx + 1] : a;
    out[i] = a + (b - a) * (src - idx);
  }
  return out;
}

export function encodeCaptureFrames(
  track: Track,
  pending: Float32Array,
  incoming: Float32Array,
  frameSamples = FRAME_SAMPLES,
): { frames: CapturedFrame[]; rest: Float32Array } {
  const total = pending.length + incoming.length;
  if (total === 0) return { frames: [], rest: pending };
  let source: Float32Array;
  if (pending.length === 0) {
    source = incoming;
  } else if (incoming.length === 0) {
    source = pending;
  } else {
    source = new Float32Array(total);
    source.set(pending, 0);
    source.set(incoming, pending.length);
  }
  const frames: CapturedFrame[] = [];
  let offset = 0;
  while (offset + frameSamples <= source.length) {
    frames.push({ track, pcm: floatToS16le(source.subarray(offset, offset + frameSamples)) });
    offset += frameSamples;
  }
  return { frames, rest: source.subarray(offset) };
}
