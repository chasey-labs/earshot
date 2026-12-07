import { extractEmbedding } from "./embed.ts";

type ParentPort = {
  postMessage: (msg: unknown) => void;
  on: (event: "message", listener: (event: { data: unknown }) => void) => void;
};
type Req = { id?: number; samples?: Float32Array | number[]; sampleRate?: number; modelPath?: string };

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

function handle(raw: unknown): void {
  const req = raw as Req;
  const idField = req?.id !== undefined ? { id: req.id } : {};
  try {
    const samples = req?.samples instanceof Float32Array
      ? req.samples
      : Array.isArray(req?.samples) ? Float32Array.from(req.samples) : null;
    if (!req?.modelPath || !samples) throw new Error("invalid embed request");
    const embedding = extractEmbedding({ samples, sampleRate: req.sampleRate ?? 16000, modelPath: req.modelPath });
    parentPort?.postMessage({ ...idField, ok: true, embedding });
  } catch (err) {
    parentPort?.postMessage({ ...idField, ok: false, error: err instanceof Error ? err.message : "embed failed" });
  }
}

parentPort?.on("message", event => handle(event.data));
