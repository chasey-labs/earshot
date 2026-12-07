import { useCallback, useEffect, useRef, useState } from "react";
import type { AppSnapshot, RecordingLive } from "../shared/types";
import { glanceRecordingEqual, shareSnapshotTurns } from "./helpers";

function hydrate(raw: AppSnapshot): AppSnapshot {
  return {
    ...raw,
    autoDiarize: raw.autoDiarize ?? true,
    permissions: raw.permissions ?? { microphone: "undetermined", screen: "undetermined" },
    recording: raw.recording ?? null,
    playingSessionId: raw.playingSessionId ?? null,
    playback: raw.playback ?? null,
    capturePhase: raw.capturePhase ?? (raw.recording ? "recording" : "idle"),
    sessions: raw.sessions ?? [],
    selectedId: raw.selectedId ?? null,
    selected: raw.selected ?? null,
    libraryRequest: raw.libraryRequest ?? 0,
  };
}

function subscribeCoalesced(refresh: () => Promise<void>, onFocus = false): () => void {
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      void refresh();
    });
  };
  const off = window.earshot.onChange(schedule);
  if (onFocus) window.addEventListener("focus", schedule);
  return () => {
    off();
    if (onFocus) window.removeEventListener("focus", schedule);
  };
}

export function useSnapshot() {
  const [state, setState] = useState<{ snap: AppSnapshot | null; error: string | null }>({ snap: null, error: null });
  const request = useRef(0);
  const active = useRef(false);

  const refresh = useCallback(async () => {
    if (typeof window.earshot === "undefined") return;
    const ticket = ++request.current;
    try {
      const next = hydrate(await window.earshot.snapshot());
      if (active.current && ticket === request.current) {
        setState(prev => ({ snap: shareSnapshotTurns(prev.snap, next), error: null }));
      }
    } catch {
      if (active.current && ticket === request.current) {
        setState(prev => ({ ...prev, error: "无法更新会话，请重试" }));
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window.earshot === "undefined") return;
    active.current = true;
    void refresh();
    const off = subscribeCoalesced(refresh, true);
    return () => { active.current = false; request.current++; off(); };
  }, [refresh]);

  return { ...state, refresh };
}

export function useGlanceSnapshot(): RecordingLive | null {
  const [recording, setRecording] = useState<RecordingLive | null>(null);
  const stableRef = useRef<RecordingLive | null>(null);

  const refresh = useCallback(async () => {
    if (typeof window.earshot === "undefined") return;
    const next = hydrate(await window.earshot.snapshot()).recording;
    if (glanceRecordingEqual(stableRef.current, next)) return;
    stableRef.current = next;
    setRecording(next);
  }, []);

  useEffect(() => {
    if (typeof window.earshot === "undefined") return;
    void refresh();
    return subscribeCoalesced(refresh);
  }, [refresh]);

  return recording;
}
