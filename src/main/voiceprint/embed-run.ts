import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findVoiceprintModel } from "./book.ts";

type UtilityChild = {
  pid?: number;
  postMessage: (msg: unknown) => void;
  kill: () => void;
  on: (event: "message" | "spawn" | "exit", listener: (...args: never[]) => void) => void;
  off?: (event: "message" | "spawn" | "exit", listener: (...args: never[]) => void) => void;
  removeListener?: (event: "message" | "spawn" | "exit", listener: (...args: never[]) => void) => void;
};
type UtilityProcessMod = { fork: (modulePath: string) => UtilityChild };

export type EmbedFn = (pcm: Float32Array, signal?: AbortSignal) => Promise<Float32Array | null>;

const IDLE_MS = 10_000;
let embeddingQueue: Promise<unknown> = Promise.resolve();
let nextReqId = 1;
let pooled: {
  child: UtilityChild;
  workerPath: string;
  fork: UtilityProcessMod["fork"];
  idleTimer: ReturnType<typeof setTimeout> | null;
  onIdleExit: () => void;
} | null = null;

function detach(child: UtilityChild, event: "message" | "spawn" | "exit", fn: (...args: never[]) => void): void {
  (child.off ?? child.removeListener)?.call(child, event, fn);
}

export function disposeVoiceprintWorker(): void {
  const entry = pooled;
  pooled = null;
  if (!entry) return;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  detach(entry.child, "exit", entry.onIdleExit as (...args: never[]) => void);
  try { entry.child.kill(); } catch { /* already exited */ }
}

export async function defaultEmbed(samples: Float32Array, signal?: AbortSignal): Promise<Float32Array | null> {
  const modelPath = findVoiceprintModel();
  if (!modelPath) return null;
  try {
    const work = embeddingQueue.then(() => embedViaChild(samples, modelPath, { signal }));
    embeddingQueue = work.catch(() => undefined);
    return await work;
  } catch (err) {
    console.error("[earshot] voiceprint embed failed", err);
    return null;
  }
}

export async function embedViaChild(samples: Float32Array, modelPath: string, opts: {
  signal?: AbortSignal; fork?: UtilityProcessMod["fork"]; workerPath?: string;
} = {}): Promise<Float32Array> {
  opts.signal?.throwIfAborted();
  const workerPath = opts.workerPath ?? voiceprintWorkerPath();
  const fork = opts.fork ?? await loadUtilityFork();
  opts.signal?.throwIfAborted();
  if (!fork) {
    const { extractEmbedding } = await import("./embed.ts");
    return extractEmbedding({ samples, sampleRate: 16000, modelPath });
  }
  if (!existsSync(workerPath)) throw new Error("voiceprint worker missing");

  let child: UtilityChild;
  if (pooled && pooled.workerPath === workerPath && pooled.fork === fork) {
    if (pooled.idleTimer) clearTimeout(pooled.idleTimer);
    detach(pooled.child, "exit", pooled.onIdleExit as (...args: never[]) => void);
    child = pooled.child;
    pooled = null;
  } else {
    disposeVoiceprintWorker();
    child = fork(workerPath);
  }

  const reqId = nextReqId++;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(new Error("voiceprint worker timeout")), 60_000);
    const finish = (err: Error | null, embedding?: Float32Array, keepAlive = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", aborted);
      detach(child, "exit", onExit as (...args: never[]) => void);
      detach(child, "message", onMessage as (...args: never[]) => void);
      detach(child, "spawn", send as (...args: never[]) => void);
      if (keepAlive && !err) {
        const onIdleExit = () => { if (pooled?.child === child) disposeVoiceprintWorker(); };
        const idleTimer = setTimeout(() => { if (pooled?.child === child) disposeVoiceprintWorker(); }, IDLE_MS);
        idleTimer.unref?.();
        pooled = { child, workerPath, fork, idleTimer, onIdleExit };
        child.on("exit", onIdleExit as (...args: never[]) => void);
      } else {
        try { child.kill(); } catch { /* already exited */ }
      }
      if (err) reject(err);
      else resolve(embedding ?? new Float32Array());
    };
    const aborted = () => finish(new Error("voiceprint canceled"));
    const onExit = () => finish(new Error("voiceprint worker exited"));
    const onMessage = (msg: { id?: number; ok?: boolean; embedding?: Float32Array | number[]; error?: string }) => {
      if (msg?.id !== undefined && msg.id !== reqId) return;
      const vec = msg?.embedding instanceof Float32Array
        ? msg.embedding
        : Array.isArray(msg?.embedding) ? Float32Array.from(msg.embedding) : null;
      if (!msg?.ok || !vec) { finish(new Error(msg?.error || "voiceprint worker failed")); return; }
      // Reuse child only when it acknowledges request-ID correlation (persistent worker protocol).
      finish(null, vec, msg.id === reqId);
    };
    const send = () => {
      try { child.postMessage({ id: reqId, samples, sampleRate: 16000, modelPath }); }
      catch { finish(new Error("voiceprint worker send failed")); }
    };
    opts.signal?.addEventListener("abort", aborted, { once: true });
    child.on("exit", onExit as (...args: never[]) => void);
    child.on("message", onMessage as (...args: never[]) => void);
    if (typeof child.pid === "number") send();
    else child.on("spawn", send as (...args: never[]) => void);
  });
}

function voiceprintWorkerPath(): string {
  const here = typeof __dirname === "string" ? __dirname : dirname(fileURLToPath(import.meta.url));
  return join(here, "voiceprint-worker.js");
}

async function loadUtilityFork(): Promise<UtilityProcessMod["fork"] | null> {
  try {
    const electron = (await import("electron")) as { utilityProcess?: UtilityProcessMod };
    return electron.utilityProcess?.fork ?? null;
  } catch { return null; }
}
