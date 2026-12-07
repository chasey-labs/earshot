import { appendFileSync, chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RealtimeFailureCategory, Track, TranscriptTurn } from "../shared/types";
import type { RealtimeSentence } from "./providers/realtime.ts";
import type { SessionStore } from "./store/sessions.ts";

export type RealtimeEvent = {
  track: Track; at: number; event: "connecting" | "connected" | "failed" | "retry-scheduled" | "retry-exhausted" | "stopped";
  attempt: number; taskId: string; category?: RealtimeFailureCategory; providerCode?: string; retryDelayMs?: number;
};

/** One recording owns a bounded diagnostic journal. Never accept provider payloads or text. */
export function createRealtimeEventWriter(dir: string): (event: RealtimeEvent) => void {
  const path = join(dir, "realtime-events.json");
  const events: RealtimeEvent[] = [];
  return input => {
    const event: RealtimeEvent = {
      track: input.track, at: input.at, event: input.event, attempt: input.attempt, taskId: input.taskId,
      ...(input.category ? { category: input.category } : {}),
      ...(input.providerCode ? { providerCode: input.providerCode } : {}),
      ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
    };
    events.push(event);
    if (events.length > 200) events.shift();
    try {
      if (existsSync(path)) chmodSync(path, 0o600);
      writeFileSync(path, `${JSON.stringify({ version: 1, events })}\n`, { mode: 0o600 });
    } catch { /* Recording and recovery must not depend on diagnostic storage. */ }
  };
}

export function persistLive(dir: string, turn: TranscriptTurn): void {
  appendFileSync(join(dir, "live.jsonl"), `${JSON.stringify({
    id: turn.id, track: turn.track, speaker: turn.speaker, tStartMs: turn.tStartMs, text: turn.text,
  })}\n`);
}

export function markLiveDegraded(store: SessionStore, sessionId: string, message: string): void {
  console.error("[earshot] realtime", message);
  store.patchJobs(sessionId, { live: "failed" });
}

export function createLiveBuffer() {
  const finals = new Map<string, TranscriptTurn>();
  const partials = new Map<Track, TranscriptTurn>();
  let cached: TranscriptTurn[] | null = null;

  function turns(): TranscriptTurn[] {
    if (cached) return cached;
    cached = [...finals.values(), ...partials.values()]
      .sort((a, b) => a.tStartMs - b.tStartMs || (a.track === b.track ? 0 : a.track === "you" ? -1 : 1));
    return cached;
  }

  function apply(track: Track, sentence: RealtimeSentence, sharedMicrophone = false): TranscriptTurn | null {
    const speaker = track === "you" ? (sharedMicrophone ? "现场" : "你") : "对方";
    const id = `live-${track}-${sentence.sentenceId || (sentence.final ? `f${finals.size}` : "cur")}`;
    if (finals.has(id)) return null;
    cached = null;
    const turn: TranscriptTurn = { id, track, speaker, tStartMs: sentence.tStartMs, text: sentence.text, partial: !sentence.final };
    if (!sentence.final) { partials.set(track, turn); return null; }
    partials.delete(track);
    const committed = { ...turn, partial: undefined };
    finals.set(id, committed);
    return committed;
  }

  return {
    apply,
    turns,
    reset() { finals.clear(); partials.clear(); cached = null; },
    clearPartials(track?: Track) { if (track) partials.delete(track); else partials.clear(); cached = null; },
  };
}

export type LiveBuffer = ReturnType<typeof createLiveBuffer>;
