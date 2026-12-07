import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeJson } from "../store/json.ts";

/* ── Model discovery ───────────────────────────────────────────── */

export const VOICEPRINT_MODEL = "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx";

export function findVoiceprintModel(opts?: { resourcesPath?: string; repoRoot?: string }): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const dirs = [
    opts?.resourcesPath ? join(opts.resourcesPath, "models") : "",
    typeof process.resourcesPath === "string" && process.resourcesPath ? join(process.resourcesPath, "models") : "",
    opts?.repoRoot ? join(opts.repoRoot, "models") : "",
    join(here, "../../models"),
    join(here, "../../../models"),
    join(process.cwd(), "models"),
  ];
  for (const dir of dirs) {
    if (!dir) continue;
    const path = join(dir, VOICEPRINT_MODEL);
    if (existsSync(path)) return path;
  }
  return null;
}

/* ── Similarity & cluster assignment ───────────────────────────── */

// Calibrated 2026-08-19 on sherpa sr-data 3d-speaker Chinese wavs (same ≈ 0.59, other ≈ -0.08).
export const MATCH_THRESHOLD = 0.55;

export type ClusterEmbedding = { id: string; embedding: Float32Array; samples?: Float32Array[] };
export type PersonEmbeddings = { id?: string; name: string; embeddings: Float32Array[] };
export type ClusterAssignment = { cluster: string; name: string; personId?: string; score: number };

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export function assignClusters(opts: {
  clusters: ClusterEmbedding[]; people: PersonEmbeddings[]; threshold?: number; margin?: number;
}): ClusterAssignment[] {
  const threshold = opts.threshold ?? MATCH_THRESHOLD;
  const margin = opts.margin ?? 0.1;
  const out: ClusterAssignment[] = [];
  for (const cluster of opts.clusters) {
    const samples = cluster.samples ?? [cluster.embedding];
    if (!samples.length) continue;
    const votes = samples.map(sample => {
      const candidates = opts.people
        .map(person => ({ person, score: Math.max(0, ...person.embeddings.map(template => cosine(sample, template))) }))
        .sort((a, b) => b.score - a.score);
      const best = candidates[0];
      return best && best.score >= threshold && best.score - (candidates[1]?.score ?? 0) >= margin ? best : null;
    });
    const first = votes[0];
    if (!first || votes.some(vote => !vote || vote.person !== first.person) || out.some(row => row.cluster === cluster.id)) continue;
    out.push({
      cluster: cluster.id, name: first.person.name,
      ...(first.person.id ? { personId: first.person.id } : {}),
      score: Math.min(...votes.map(vote => vote!.score)),
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/* ── Voice book persistence ────────────────────────────────────── */

const MAX_EMBEDDINGS = 3;
export type VoiceSegment = { startMs: number; endMs: number };
export type VoiceSource = { sessionId: string; artifact: string; cluster: string; segments: VoiceSegment[]; audioKey?: string; track?: "you" | "other" };
type Template = { model: string; embedding: string; source?: VoiceSource };
type Person = { id: string; name: string; templates: Template[] };

export const voiceBookPath = (rootDir: string): string => join(rootDir, "people-voice.json");
export const hasAnyVoiceprint = (rootDir: string): boolean => readVoiceBook(rootDir).length > 0;
const validEmbedding = (embedding: Float32Array): boolean =>
  embedding.length > 0 && embedding.every(Number.isFinite) && embedding.some(value => value !== 0);

function legacyId(name: string): string {
  const h = createHash("sha256").update(`earshot-person:${name}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function readPeople(rootDir: string): Person[] {
  const path = voiceBookPath(rootDir);
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (raw.schema_version === 2 && Array.isArray(raw.people)) {
    if (!raw.people.every((p: Person) => typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.templates))) throw new Error("声纹记录损坏");
    return raw.people;
  }
  if (!raw.people || typeof raw.people !== "object" || Array.isArray(raw.people)) throw new Error("声纹记录损坏");
  return Object.entries(raw.people).map(([name, rows]) => ({
    id: legacyId(name), name,
    templates: (Array.isArray(rows) ? rows : []).filter((r): r is string => typeof r === "string").map(embedding => ({ model: VOICEPRINT_MODEL, embedding })),
  }));
}

export function readVoiceBook(rootDir: string): PersonEmbeddings[] {
  try {
    return readPeople(rootDir).map(person => ({
      id: person.id, name: person.name,
      embeddings: person.templates.filter(t => t.model === VOICEPRINT_MODEL).map(t => decodeEmbedding(t.embedding)).filter(validEmbedding),
    })).filter(person => person.embeddings.length > 0);
  } catch { return []; }
}

const sampleKey = (source: VoiceSource): string => JSON.stringify(source.audioKey
  ? [source.sessionId, source.audioKey, source.track ?? "other", source.segments]
  : [source.sessionId, source.artifact, source.cluster, source.segments]);

export function addVoiceprint(rootDir: string, name: string, embedding: Float32Array, source?: VoiceSource): void {
  const trimmed = name.trim();
  if (!trimmed || !validEmbedding(embedding)) return;
  const people = readPeople(rootDir);
  let person = people.find(row => row.name === trimmed);
  if (!person) { person = { id: randomUUID(), name: trimmed, templates: [] }; people.push(person); }
  if (source) {
    const key = sampleKey(source);
    for (const row of people) row.templates = row.templates.filter(t => !t.source || sampleKey(t.source) !== key);
  }
  person.templates.push({ model: VOICEPRINT_MODEL, embedding: encodeEmbedding(embedding), ...(source ? { source } : {}) });
  person.templates = person.templates.slice(-MAX_EMBEDDINGS);
  const path = voiceBookPath(rootDir);
  mkdirSync(dirname(path), { recursive: true });
  writeJson(path, { schema_version: 2, people });
}

export function retireWrongSource(rootDir: string, name: string, source: VoiceSource): void {
  const people = readPeople(rootDir);
  let changed = false;
  for (const person of people) {
    if (person.name === name) continue;
    const before = person.templates.length;
    person.templates = person.templates.filter(template => {
      const prev = template.source;
      if (!prev || prev.sessionId !== source.sessionId) return true;
      if (!prev.audioKey || !source.audioKey) return prev.artifact !== source.artifact || prev.cluster !== source.cluster;
      const sameAudio = prev.audioKey === source.audioKey && (prev.track ?? "other") === (source.track ?? "other");
      const covered = prev.segments.every(seg => source.segments.some(span => span.startMs <= seg.startMs && span.endMs >= seg.endMs));
      return !(sameAudio && covered);
    });
    changed ||= person.templates.length !== before;
  }
  if (changed) writeJson(voiceBookPath(rootDir), { schema_version: 2, people });
}

export const encodeEmbedding = (embedding: Float32Array): string =>
  Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength).toString("base64");

export function decodeEmbedding(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64");
  if (buf.length % 4 !== 0) return new Float32Array();
  const copy = new Uint8Array(buf.length);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

/* ── Session voice-registration records ────────────────────────── */

export type EnrollmentResult = "remembered" | "insufficient" | "conflicting" | "unavailable" | "stale";
export type RegistrationState = EnrollmentResult | "pending" | "running";
export type RegistrationRecord = {
  operationId: string; name: string; artifact: string; status: RegistrationState;
  notBefore: number; attempts: number;
};
export type RegistrationRecords = Record<string, RegistrationRecord>;
const REG_FILE = "voice-registration.json";
const REG_STATES = new Set(["pending", "running", "remembered", "insufficient", "conflicting", "unavailable", "stale"]);

export function readRegistrations(dir: string): RegistrationRecords {
  const path = join(dir, REG_FILE);
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, value]) => {
      if (!value || typeof value !== "object") return false;
      const row = value as RegistrationRecord;
      return typeof row.operationId === "string" && typeof row.name === "string" && typeof row.artifact === "string"
        && REG_STATES.has(row.status) && Number.isFinite(row.notBefore) && Number.isFinite(row.attempts);
    })) as RegistrationRecords;
  } catch { return {}; }
}

export const writeRegistrations = (dir: string, records: RegistrationRecords): void => writeJson(join(dir, REG_FILE), records);
