import { closeSync, existsSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";

const WAV_HEADER = 44;
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type WavInfo = {
  audioFormat: number; sampleRate: number; channels: number;
  bitsPerSample: number; dataOffset: number; dataBytes: number;
};

export function buildWavHeader(dataBytes = 0, sampleRate = SAMPLE_RATE, channels = 1): Buffer {
  const blockAlign = channels * BYTES_PER_SAMPLE;
  const header = Buffer.alloc(WAV_HEADER);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export function hasWavBody(filePath: string): boolean {
  try { return statSync(filePath).size > WAV_HEADER; } catch { return false; }
}

export function wavDurationSec(filePath: string): number | null {
  try {
    const size = statSync(filePath).size;
    return size > WAV_HEADER ? Math.floor((size - WAV_HEADER) / BYTES_PER_SAMPLE / SAMPLE_RATE) : null;
  } catch { return null; }
}

export const sessionDurationSec = (dir: string, fallbackSec: number): number =>
  Math.max(fallbackSec, wavDurationSec(join(dir, "mic.wav")) ?? 0, wavDurationSec(join(dir, "system.wav")) ?? 0);

export const sessionHasWavBody = (dir: string): boolean =>
  hasWavBody(join(dir, "mic.wav")) || hasWavBody(join(dir, "system.wav"));

export function repairWavHeader(filePath: string): void {
  if (!existsSync(filePath)) return;
  const size = statSync(filePath).size;
  if (size < WAV_HEADER) return;
  const fd = openSync(filePath, "r+");
  try {
    const buf = Buffer.alloc(4);
    readSync(fd, buf, 0, 4, 0);
    if (buf.toString("ascii") !== "RIFF") return;
    buf.writeUInt32LE(size - 8);
    writeSync(fd, buf, 0, 4, 4);
    buf.writeUInt32LE(size - WAV_HEADER);
    writeSync(fd, buf, 0, 4, 40);
  } finally { closeSync(fd); }
}

export function repairSessionWavs(dir: string): void {
  repairWavHeader(join(dir, "mic.wav"));
  repairWavHeader(join(dir, "system.wav"));
}

export function createPcmWavWriter(filePath: string) {
  const fd = openSync(filePath, "w");
  writeSync(fd, buildWavHeader(0));
  return {
    write(pcm: Buffer): void { if (pcm.length > 0) writeSync(fd, pcm); },
    close(): void { closeSync(fd); repairWavHeader(filePath); },
  };
}

function inspectWavFd(fd: number): WavInfo {
  const ident = Buffer.alloc(12);
  readSync(fd, ident, 0, 12, 0);
  if (ident.toString("ascii", 0, 4) !== "RIFF" || ident.toString("ascii", 8, 12) !== "WAVE") throw new Error("not a WAVE file");
  let pos = 12, sampleRate = SAMPLE_RATE, channels = 1, bitsPerSample = 16, audioFormat = 0;
  const hdr = Buffer.alloc(8);
  for (;;) {
    if (readSync(fd, hdr, 0, 8, pos) < 8) throw new Error("WAVE data chunk missing");
    const id = hdr.toString("ascii", 0, 4);
    const size = hdr.readUInt32LE(4);
    pos += 8;
    if (id === "fmt ") {
      if (size < 16) throw new Error("WAVE format chunk is incomplete");
      const fmt = Buffer.alloc(16);
      readSync(fd, fmt, 0, 16, pos);
      audioFormat = fmt.readUInt16LE(0);
      channels = fmt.readUInt16LE(2);
      sampleRate = fmt.readUInt32LE(4);
      bitsPerSample = fmt.readUInt16LE(14);
    }
    if (id === "data") return { audioFormat, sampleRate, channels, bitsPerSample, dataOffset: pos, dataBytes: size };
    pos += size + (size % 2);
  }
}

export function inspectWav(path: string): WavInfo {
  const fd = openSync(path, "r");
  try { return inspectWavFd(fd); } finally { closeSync(fd); }
}

export function wavDurationMs(path: string): number {
  const info = inspectWav(path);
  const bytesPerSec = info.sampleRate * info.channels * (info.bitsPerSample / 8);
  return bytesPerSec > 0 ? (info.dataBytes / bytesPerSec) * 1000 : 0;
}

export function s16leToFloat32(pcm: Buffer): Float32Array {
  const count = pcm.length >> 1;
  const out = new Float32Array(count);
  const scale = 1 / 32768;
  if (LITTLE_ENDIAN && (pcm.byteOffset & 1) === 0) {
    const view = new Int16Array(pcm.buffer, pcm.byteOffset, count);
    for (let i = 0; i < count; i += 1) out[i] = view[i] * scale;
    return out;
  }
  for (let i = 0; i < count; i += 1) out[i] = pcm.readInt16LE(i * 2) * scale;
  return out;
}

function readRangeFromFd(fd: number, info: WavInfo, startMs: number, endMs: number): Buffer {
  const bytesPerSample = (info.bitsPerSample / 8) * info.channels;
  if (bytesPerSample <= 0) return Buffer.alloc(0);
  const startSample = Math.max(0, Math.floor((startMs * info.sampleRate) / 1000));
  const endSample = Math.max(startSample, Math.ceil((endMs * info.sampleRate) / 1000));
  const startByte = startSample * bytesPerSample;
  const length = Math.max(0, Math.min((endSample - startSample) * bytesPerSample, info.dataBytes - startByte));
  const buf = Buffer.alloc(length);
  if (length > 0) readSync(fd, buf, 0, length, info.dataOffset + startByte);
  return buf;
}

export function readWavRange(path: string, startMs: number, endMs: number): Buffer {
  const fd = openSync(path, "r");
  try { return readRangeFromFd(fd, inspectWavFd(fd), startMs, endMs); } finally { closeSync(fd); }
}

export function withWavReader<T>(path: string, fn: (info: WavInfo, readRange: (startMs: number, endMs: number) => Buffer) => T): T {
  const fd = openSync(path, "r");
  try {
    const info = inspectWavFd(fd);
    return fn(info, (startMs, endMs) => readRangeFromFd(fd, info, startMs, endMs));
  } finally { closeSync(fd); }
}
