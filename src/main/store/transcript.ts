import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Track, TranscriptTurn } from "../../shared/types";

export function clusterName(index: number): string {
  if (!Number.isFinite(index) || index < 0) return "对方";
  let n = Math.floor(index);
  let label = "";
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `小 ${label}`;
}

export function speakerFromId(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) return clusterName(raw);
  const match = typeof raw === "string" ? raw.match(/(\d+)/) : null;
  return match ? clusterName(Number(match[1])) : "对方";
}

const compareTurns = (a: TranscriptTurn, b: TranscriptTurn) =>
  a.tStartMs - b.tStartMs || (a.track === b.track ? 0 : a.track === "you" ? -1 : 1);

export const mergeTurns = (mic: TranscriptTurn[], system: TranscriptTurn[]): TranscriptTurn[] =>
  [...mic, ...system].sort(compareTurns);

export const applyNames = (turns: TranscriptTurn[], names: Record<string, string>): TranscriptTurn[] =>
  Object.keys(names).length ? turns.map(turn => names[turn.speaker] ? { ...turn, speaker: names[turn.speaker] } : turn) : turns;

export function parseLiveJsonl(raw: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as Partial<TranscriptTurn>;
      if (typeof row.id !== "string" || typeof row.text !== "string") continue;
      const track: Track = row.track === "you" ? "you" : "other";
      turns.push({
        id: row.id, track,
        speaker: typeof row.speaker === "string" ? row.speaker : track === "you" ? "你" : "对方",
        tStartMs: typeof row.tStartMs === "number" ? row.tStartMs : 0,
        text: row.text,
      });
    } catch { /* skip corrupt line */ }
  }
  return turns.sort(compareTurns);
}

function isTurn(value: unknown): value is TranscriptTurn {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<TranscriptTurn>;
  return typeof r.id === "string" && (r.track === "you" || r.track === "other")
    && typeof r.speaker === "string" && typeof r.tStartMs === "number" && typeof r.text === "string";
}

function parseRefinedTurns(raw: string): unknown[] {
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== "object" || !("turns" in data) || !Array.isArray(data.turns)) {
    throw new Error("精修稿格式无效");
  }
  return data.turns;
}

export function parseRefinedJson(raw: string): TranscriptTurn[] {
  try { return parseRefinedTurns(raw).filter(isTurn); }
  catch { return []; }
}

function loadTranscriptFile(path: string, parse: (raw: string) => TranscriptTurn[]) {
  try {
    const raw = readFileSync(path, "utf8");
    return { raw, parse: () => parse(raw) };
  } catch {
    // The artifact can disappear or be unreadable while the rest of the library is healthy.
    return null;
  }
}

export function readRefinedFile(path: string): TranscriptTurn[] {
  const turns = parseRefinedTurns(readFileSync(path, "utf8"));
  if (!turns.every(isTurn)) throw new Error("精修稿格式无效");
  return turns;
}

export function loadTranscript(dir: string, currentRefined: string | null) {
  const refinedPath = currentRefined ? join(dir, currentRefined) : "";
  return refinedPath && existsSync(refinedPath)
    ? loadTranscriptFile(refinedPath, parseRefinedJson)
    : loadTranscriptFile(join(dir, "live.jsonl"), parseLiveJsonl);
}

export function sessionTranscript(dir: string, currentRefined: string | null, names: Record<string, string>): TranscriptTurn[] {
  return applyNames(loadTranscript(dir, currentRefined)?.parse() ?? [], names);
}
