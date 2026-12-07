import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { audioKey } from "../providers/file-asr.ts";
import type { SessionStore } from "../store/sessions.ts";
import { readWavRange, s16leToFloat32, withWavReader } from "../store/wav.ts";
import {
  addVoiceprint, assignClusters, cosine, hasAnyVoiceprint, MATCH_THRESHOLD, readVoiceBook, retireWrongSource,
  type ClusterEmbedding, type EnrollmentResult, type VoiceSegment,
} from "./book.ts";
import { defaultEmbed, type EmbedFn } from "./embed-run.ts";

export type { EmbedFn, EnrollmentResult, VoiceSegment };
export type VoiceCluster = { speaker: string; segments: VoiceSegment[]; track?: "you" | "other" };
export type VoiceSample = { segment: VoiceSegment; pcm: Buffer };
export type VoiceEvidence =
  | { status: "ready"; embeddings: Float32Array[]; segments: VoiceSegment[] }
  | { status: "insufficient" | "conflicting" | "unavailable" };

export const MIN_CLUSTER_MS = 6000;
export const MAX_CLUSTER_MS = 10000;

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const QUANTIZATION_RMS = 8;
const RELATIVE_ACTIVITY = 0.1;

function pcmSamples(pcm: Buffer): Int16Array {
  const count = pcm.length >> 1;
  if (LITTLE_ENDIAN && (pcm.byteOffset & 1) === 0) return new Int16Array(pcm.buffer, pcm.byteOffset, count);
  const copy = new Int16Array(count);
  for (let i = 0; i < count; i += 1) copy[i] = pcm.readInt16LE(i * 2);
  return copy;
}

function hasPeriodicRegion(samples: Int16Array): boolean {
  const window = new Float64Array(640);
  for (let probe = 0; probe < 8; probe += 1) {
    const start = Math.floor((probe * (samples.length - 640)) / 7);
    let mean = 0;
    for (let i = 0; i < 640; i += 1) { const v = samples[start + i]!; window[i] = v; mean += v; }
    mean /= 640;
    for (let i = 0; i < 640; i += 1) window[i] -= mean;
    for (let lag = 32; lag <= 268; lag += 4) {
      let cross = 0, left = 0, right = 0;
      for (let i = lag; i < 640; i += 2) {
        const a = window[i]!, b = window[i - lag]!;
        cross += a * b; left += a * a; right += b * b;
      }
      if (left > 0 && right > 0 && cross / Math.sqrt(left * right) >= 0.5) return true;
    }
  }
  return false;
}

function audible(pcm: Buffer): boolean {
  if (pcm.length < 2 * 16000 * 2) return false;
  const samples = pcmSamples(pcm);
  const rms: number[] = [];
  let clipped = 0;
  for (let offset = 0; offset + 320 <= samples.length; offset += 320) {
    let sum = 0, energy = 0;
    for (let i = offset; i < offset + 320; i += 1) {
      const v = samples[i]!;
      sum += v; energy += v * v;
      if (v >= 32700 || v <= -32700) clipped += 1;
    }
    rms.push(Math.sqrt(Math.max(0, energy / 320 - (sum / 320) ** 2)));
  }
  if (!rms.length || clipped / samples.length >= 0.02) return false;
  const ranked = [...rms].sort((a, b) => a - b);
  const reference = ranked[Math.floor((ranked.length - 1) * 0.9)]!;
  if (reference < QUANTIZATION_RMS) return false;
  const floor = Math.max(QUANTIZATION_RMS, reference * RELATIVE_ACTIVITY);
  if (rms.filter(v => v >= floor).length / rms.length < 0.6) return false;
  const low = ranked[Math.floor((ranked.length - 1) * 0.1)]!;
  return !(reference <= low * Math.SQRT2 && !hasPeriodicRegion(samples));
}

export function selectVoiceSamples(wavPath: string, cluster: VoiceCluster, all: VoiceCluster[]): VoiceSample[] {
  return withWavReader(wavPath, (info, readRange) => {
    const bytesPerSec = info.sampleRate * info.channels * (info.bitsPerSample / 8);
    const durationMs = bytesPerSec > 0 ? (info.dataBytes / bytesPerSec) * 1000 : 0;
    const valid = (seg: VoiceSegment) => Number.isFinite(seg.startMs) && Number.isFinite(seg.endMs) && seg.endMs > seg.startMs;
    const spans: VoiceSegment[] = [];
    for (const row of cluster.segments.filter(valid).sort((a, b) => a.startMs - b.startMs)) {
      const span = { startMs: Math.max(0, row.startMs), endMs: Math.min(durationMs, row.endMs) };
      const last = spans.at(-1);
      if (last && span.startMs <= last.endMs) last.endMs = Math.max(last.endMs, span.endMs);
      else if (span.endMs > span.startMs) spans.push(span);
    }
    let clean = spans;
    for (const overlap of all.filter(o => o.speaker !== cluster.speaker && (o.track ?? "other") === (cluster.track ?? "other")).flatMap(o => o.segments).filter(valid)) {
      clean = clean.flatMap(span => overlap.endMs <= span.startMs || overlap.startMs >= span.endMs ? [span] : [
        { startMs: span.startMs, endMs: Math.min(span.endMs, overlap.startMs) },
        { startMs: Math.max(span.startMs, overlap.endMs), endMs: span.endMs },
      ].filter(valid));
    }
    const candidates: VoiceSegment[] = [];
    for (const span of clean) {
      for (let startMs = span.startMs; startMs + 2000 <= span.endMs; startMs += 4000) {
        candidates.push({ startMs, endMs: Math.min(startMs + 4000, span.endMs) });
      }
    }
    const n = Math.min(12, candidates.length);
    const indices = [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (candidates.length - 1)) / Math.max(1, n - 1))))];
    const out: VoiceSample[] = [];
    for (const idx of indices) {
      const segment = candidates[idx]!;
      const pcm = readRange(segment.startMs, segment.endMs);
      if (audible(pcm)) out.push({ segment, pcm });
    }
    return out.length <= 3 ? out : [out[0]!, out[Math.floor((out.length - 1) / 2)]!, out.at(-1)!];
  });
}

export function pickSegments(segments: VoiceSegment[]): VoiceSegment[] {
  const ranked = segments.filter(s => s.endMs > s.startMs).sort((a, b) => (b.endMs - b.startMs) - (a.endMs - a.startMs) || a.startMs - b.startMs);
  const chosen: VoiceSegment[] = [];
  let total = 0;
  for (const seg of ranked) {
    if (total >= MIN_CLUSTER_MS) break;
    const d = seg.endMs - seg.startMs;
    if (total + d > MAX_CLUSTER_MS) { chosen.push({ startMs: seg.startMs, endMs: seg.startMs + (MAX_CLUSTER_MS - total) }); break; }
    chosen.push(seg);
    total += d;
  }
  return chosen.sort((a, b) => a.startMs - b.startMs);
}

export const selectClusterPcm = (wavPath: string, cluster: VoiceCluster): Buffer =>
  Buffer.concat(pickSegments(cluster.segments).map(seg => readWavRange(wavPath, seg.startMs, seg.endMs)));

export function parseSpeakerClusters(raw: unknown): VoiceCluster[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { clusters?: unknown }).clusters)) return [];
  const out: VoiceCluster[] = [];
  for (const row of (raw as { clusters: unknown[] }).clusters) {
    if (!row || typeof row !== "object") continue;
    const item = row as { speaker?: unknown; segments?: unknown; track?: unknown };
    if (typeof item.speaker !== "string" || !item.speaker.trim() || !Array.isArray(item.segments)) continue;
    const segments: VoiceSegment[] = [];
    for (const seg of item.segments) {
      if (!seg || typeof seg !== "object") continue;
      const { startMs, endMs } = seg as { startMs?: unknown; endMs?: unknown };
      if (typeof startMs === "number" && typeof endMs === "number" && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        segments.push({ startMs, endMs });
      }
    }
    if (segments.length) out.push({ speaker: item.speaker, segments, ...(item.track === "you" ? { track: "you" as const } : {}) });
  }
  return out;
}

export function clustersFromTurns(
  turns: Array<{ speaker: string; tStartMs: number; tEndMs?: number; track?: string }>,
  durationMs: number,
  track: "you" | "other" = "other",
): VoiceCluster[] {
  const bySpeaker = new Map<string, VoiceSegment[]>();
  for (const row of turns) {
    if ((row.track ?? "other") !== track || row.speaker === "你" || !row.speaker) continue;
    if (!Number.isFinite(row.tStartMs) || typeof row.tEndMs !== "number" || !Number.isFinite(row.tEndMs)) continue;
    const startMs = Math.max(0, row.tStartMs);
    const endMs = Math.min(durationMs, row.tEndMs);
    if (endMs <= startMs) continue;
    const list = bySpeaker.get(row.speaker) ?? [];
    list.push({ startMs, endMs });
    bySpeaker.set(row.speaker, list);
  }
  return [...bySpeaker.entries()].map(([speaker, segments]) => ({ speaker, segments, ...(track === "you" ? { track } : {}) }));
}

export async function voiceEvidence(wav: string, cluster: VoiceCluster, clusters: VoiceCluster[], embed: EmbedFn, opts: {
  signal?: AbortSignal; isCurrent?: () => boolean;
} = {}): Promise<VoiceEvidence> {
  const samples = selectVoiceSamples(wav, cluster, clusters);
  if (samples.length < 2 || samples.reduce((total, s) => total + s.pcm.length, 0) < 6 * 32000) return { status: "insufficient" };
  const embeddings: Float32Array[] = [];
  for (const sample of samples) {
    opts.signal?.throwIfAborted();
    if (opts.isCurrent?.() === false) return { status: "unavailable" };
    const embedding = await embed(s16leToFloat32(sample.pcm), opts.signal);
    opts.signal?.throwIfAborted();
    if (!embedding?.length || !embedding.every(Number.isFinite) || cosine(embedding, embedding) < 0.99) return { status: "unavailable" };
    if (embeddings.some(prev => cosine(prev, embedding) < MATCH_THRESHOLD)) return { status: "conflicting" };
    embeddings.push(embedding);
  }
  return { status: "ready", embeddings, segments: samples.map(s => s.segment) };
}

/* ── Session identification & speaker enrollment ───────────────── */

function loadSessionClusters(store: SessionStore, sessionId: string) {
  const doc = store.readSession(sessionId);
  const speakersName = doc?.jobs.speakers.current;
  if (!doc || !speakersName) return null;
  const dir = store.sessionDir(sessionId);
  const clusters = parseSpeakerClusters(JSON.parse(readFileSync(join(dir, speakersName), "utf8")));
  return { doc, dir, speakersName, clusters };
}

export async function identifySession(opts: { store: SessionStore; sessionId: string; embed?: EmbedFn; signal?: AbortSignal }): Promise<void> {
  try {
    if (!hasAnyVoiceprint(opts.store.rootDir)) return;
    const embed = opts.embed ?? defaultEmbed;
    let loaded: ReturnType<typeof loadSessionClusters>;
    try { loaded = loadSessionClusters(opts.store, opts.sessionId); } catch { return; }
    if (!loaded) return;
    const { doc, dir, speakersName, clusters } = loaded;
    const names = opts.store.readNames(opts.sessionId);
    const pending = clusters.filter(c => !names[c.speaker] && c.speaker !== "你");
    if (!pending.length) return;
    const embeddings: ClusterEmbedding[] = [];
    for (const cluster of pending) {
      if (opts.signal?.aborted) return;
      const wavPath = join(dir, cluster.track === "you" ? "mic.wav" : "system.wav");
      if (!existsSync(wavPath)) continue;
      const evidence = await voiceEvidence(wavPath, cluster, clusters, embed, { signal: opts.signal });
      if (evidence.status === "ready") embeddings.push({ id: cluster.speaker, embedding: evidence.embeddings[0]!, samples: evidence.embeddings });
    }
    const hits = assignClusters({ clusters: embeddings, people: readVoiceBook(opts.store.rootDir) });
    if (!hits.length) return;
    const latest = opts.store.readSession(opts.sessionId);
    if (opts.signal?.aborted || !latest || latest.jobs.speakers.current !== speakersName || latest.jobs.refined.current !== doc.jobs.refined.current) return;
    const currentNames = opts.store.readNames(opts.sessionId);
    const autoNames: Record<string, string> = {};
    for (const hit of hits) {
      if (currentNames[hit.cluster]) continue;
      if (opts.store.renameSpeaker({ sessionId: opts.sessionId, from: hit.cluster, to: hit.name }).ok) autoNames[hit.cluster] = hit.name;
    }
    if (Object.keys(autoNames).length) writeFileSync(join(dir, "auto-names.json"), `${JSON.stringify(autoNames, null, 2)}\n`);
  } catch (err) {
    console.error("[earshot] voiceprint identify failed", err);
  }
}

export async function enrollSpeaker(opts: {
  store: SessionStore; sessionId: string; from: string; to: string; embed?: EmbedFn; isCurrent?: () => boolean;
}): Promise<EnrollmentResult> {
  try {
    const embed = opts.embed ?? defaultEmbed;
    const to = opts.to.trim();
    if (!to || to === "你" || opts.isCurrent?.() === false) return "stale";
    let loaded: ReturnType<typeof loadSessionClusters>;
    try { loaded = loadSessionClusters(opts.store, opts.sessionId); } catch { return "unavailable"; }
    if (!loaded) return "insufficient";
    const { doc, dir, speakersName, clusters } = loaded;
    const names = opts.store.readNames(opts.sessionId);
    const cluster = opts.isCurrent
      ? clusters.find(c => c.speaker === opts.from)
      : clusters.find(c => c.speaker === opts.from.trim()) ?? clusters.find(c => names[c.speaker] === to || c.speaker === to);
    if (!cluster) return "insufficient";
    if (opts.store.readNames(opts.sessionId)[cluster.speaker] !== to) return "stale";
    const wavPath = join(dir, cluster.track === "you" ? "mic.wav" : "system.wav");
    if (!existsSync(wavPath)) return "insufficient";
    const source = {
      sessionId: opts.sessionId, artifact: speakersName, cluster: cluster.speaker,
      segments: cluster.segments, track: cluster.track ?? "other" as const, audioKey: await audioKey(wavPath, true),
    };
    if (opts.isCurrent?.() === false || opts.store.readNames(opts.sessionId)[cluster.speaker] !== to) return "stale";
    retireWrongSource(opts.store.rootDir, to, source);
    const evidence = await voiceEvidence(wavPath, cluster, clusters, embed, { isCurrent: opts.isCurrent });
    if (evidence.status !== "ready") return evidence.status;
    const latest = opts.store.readSession(opts.sessionId);
    if (opts.isCurrent?.() === false || latest?.jobs.speakers.current !== speakersName || latest?.jobs.refined.current !== doc.jobs.refined.current) return "stale";
    if (opts.store.readNames(opts.sessionId)[cluster.speaker] !== to) return "stale";
    for (const [index, embedding] of evidence.embeddings.entries()) {
      addVoiceprint(opts.store.rootDir, to, embedding, { ...source, segments: [evidence.segments[index]!] });
    }
    return "remembered";
  } catch {
    console.error("[earshot] voiceprint enroll unavailable");
    return "unavailable";
  }
}
