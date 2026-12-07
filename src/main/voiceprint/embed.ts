import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

type SherpaExtractor = {
  dim: number;
  createStream: () => { acceptWaveform: (wave: { sampleRate: number; samples: Float32Array }) => void };
  compute: (stream: unknown, enableExternalBuffer?: boolean) => Float32Array | number[];
};

type SherpaOnnx = {
  SpeakerEmbeddingExtractor: new (config: { model: string; numThreads?: number; debug?: boolean; provider?: string }) => SherpaExtractor;
};

export const EMBEDDING_DIM = 192;

let cached: { modelPath: string; extractor: SherpaExtractor } | null = null;

function getExtractor(modelPath: string): SherpaExtractor {
  if (cached?.modelPath === modelPath) return cached.extractor;
  const sherpa = loadSherpa();
  const numThreads = Math.min(4, Math.max(1, availableParallelism() >> 1));
  const extractor = new sherpa.SpeakerEmbeddingExtractor({ model: modelPath, numThreads, debug: false, provider: "cpu" });
  cached = { modelPath, extractor };
  return extractor;
}

export function extractEmbedding(opts: { samples: Float32Array; sampleRate?: number; modelPath: string }): Float32Array {
  if (!existsSync(opts.modelPath)) throw new Error("voiceprint model missing");
  if (opts.samples.length < 16000) throw new Error("not enough audio");
  const extractor = getExtractor(opts.modelPath);
  const stream = extractor.createStream();
  stream.acceptWaveform({ sampleRate: opts.sampleRate ?? 16000, samples: opts.samples });
  // Electron disallows external ArrayBuffers; request Sherpa-owned data copied into V8.
  const raw = extractor.compute(stream, false);
  const embedding = raw instanceof Float32Array ? raw : new Float32Array(raw);
  if (embedding.length !== EMBEDDING_DIM) throw new Error(`unexpected embedding dim ${embedding.length}`);
  return new Float32Array(embedding);
}

export function loadSherpa(): SherpaOnnx {
  return createRequire(import.meta.url)("sherpa-onnx-node") as SherpaOnnx;
}
