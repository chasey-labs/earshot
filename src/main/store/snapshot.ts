import type { AppSnapshot, CapturePhase, PermissionState, PlaybackState, RealtimeConnectionDetail, RealtimeStatus, SessionJobs, TranscriptTurn } from "../../shared/types";
import type { SessionStore } from "./sessions";

export type RecordingRuntime = {
  sessionId: string; startedAt: string; stoppedAt?: string; glanceVisible: boolean;
  connection?: RealtimeStatus; connectionDetail?: RealtimeConnectionDetail;
  storageWarning?: string; turns?: TranscriptTurn[];
};
export type JobFailReasons = Map<string, { refined?: string; speakers?: string }>;
export type SnapshotRuntime = {
  hasApiKey: boolean; permissions: { microphone: PermissionState; screen: PermissionState };
  recording: RecordingRuntime | null; playingSessionId: string | null; playback?: PlaybackState | null;
  capturePhase?: CapturePhase; selectedId: string | null; libraryRequest?: number;
  jobFailReasons?: JobFailReasons; now?: number;
};

function mergeJobReasons(jobs: SessionJobs, reasons?: { refined?: string; speakers?: string }): SessionJobs {
  if (!reasons) return jobs;
  return {
    ...jobs,
    failedReason: jobs.refined === "failed" ? reasons.refined : undefined,
    speakersFailReason: jobs.speakers === "failed" ? reasons.speakers : undefined,
  };
}

export function assembleSnapshot(store: SessionStore, runtime: SnapshotRuntime): AppSnapshot {
  const now = runtime.now ?? Date.now();
  const rec = runtime.recording;
  const recordingDuration = rec
    ? Math.max(0, Math.floor(((rec.stoppedAt ? Date.parse(rec.stoppedAt) : now) - Date.parse(rec.startedAt)) / 1000))
    : 0;
  const sessions = store.listSummaries().map(row => ({
    ...row,
    durationSec: row.id === rec?.sessionId ? recordingDuration : row.durationSec,
    jobs: mergeJobReasons(row.jobs, runtime.jobFailReasons?.get(row.id)),
  }));
  const selectedId = runtime.selectedId;
  const liveSummary = sessions.find(row => row.id === selectedId && row.id === rec?.sessionId);
  // Live text already comes from the recording buffer; avoid rereading an ever-growing JSONL file each frame.
  const selected = liveSummary && rec?.turns
    ? { ...liveSummary, ...store.readBookmarkState(liveSummary.id), endedAt: null, turns: rec.turns, people: [], durationSec: recordingDuration }
    : selectedId ? store.getDetail(selectedId) : null;
  const prefs = store.readPrefs();
  return {
    hasApiKey: runtime.hasApiKey,
    autoDiarize: prefs.autoDiarize,
    autoTitle: prefs.autoTitle === true,
    sharedMicrophone: prefs.sharedMicrophone === true,
    permissions: runtime.permissions,
    playingSessionId: runtime.playingSessionId,
    playback: runtime.playback ? {
      ...runtime.playback,
      title: sessions.find(row => row.id === runtime.playback?.sessionId)?.title ?? runtime.playback.title,
    } : null,
    capturePhase: runtime.capturePhase ?? (rec ? "recording" : "idle"),
    recording: rec ? {
      sessionId: rec.sessionId,
      elapsedSec: recordingDuration,
      glanceVisible: rec.glanceVisible,
      connection: rec.connection ?? "connecting",
      connectionDetail: rec.connectionDetail,
      storageWarning: rec.storageWarning,
      phase: runtime.capturePhase ?? "recording",
      turns: rec.turns ?? [],
    } : null,
    sessions,
    selectedId,
    libraryRequest: runtime.libraryRequest ?? 0,
    selected: selected ? {
      ...selected,
      turns: selected.id === rec?.sessionId ? rec.turns ?? selected.turns : selected.turns,
      jobs: mergeJobReasons(selected.jobs, runtime.jobFailReasons?.get(selected.id)),
    } : null,
  };
}
