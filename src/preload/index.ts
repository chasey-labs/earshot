import { contextBridge, ipcRenderer } from "electron";
import type { EarshotApi } from "../shared/types";

const INVOKES = [
  "searchTranscripts", "correctTurn", "undoTurnCorrection", "resetTurnCorrection",
  "addBookmark", "deleteBookmark", "hotwordStatus", "saveHotwords", "syncHotwords",
  "usageSummary", "openBilling", "importAudio", "cancelAudioImport", "setPlaybackRate",
  "snapshot", "saveKey", "requestMic", "requestScreen", "openPrivacy", "openKeyPage",
  "start", "stop", "retryRealtime", "selectSession", "setAutoDiarize", "setAutoTitle",
  "setSharedMicrophone", "renameSpeaker", "undoSpeakerRename", "renameSession",
  "retryJob", "cancelJob", "hideGlance", "showGlance", "showLibrary", "playSession",
  "pausePlayback", "resumePlayback", "seekPlayback", "stopPlayback", "playbackHost",
  "dictationSnapshot", "beginDictation", "endDictation", "cancelDictation",
  "retryDictation", "insertDictation", "copyDictation", "setShortcutCapture",
  "saveShortcuts", "requestAccessibility", "deleteSession", "undoDeleteSession",
  "revealSession", "revealExport", "copyTranscript", "exportTranscript",
] as const;

type InvokeKey = Exclude<keyof EarshotApi, "reportPlayback" | "onPlaybackCommand" | "onDictation" | "onChange">;
type _CheckInvokes = Exclude<InvokeKey, (typeof INVOKES)[number]> extends never ? true : never;
const _exhaustive: _CheckInvokes = true;
void _exhaustive;

function listen<T extends unknown[]>(channel: string, fn: (...args: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: T) => fn(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const invokes = Object.fromEntries(
  INVOKES.map(name => [name, (...args: unknown[]) => ipcRenderer.invoke(`app:${name}`, ...args)]),
);

contextBridge.exposeInMainWorld("earshot", {
  ...invokes,
  reportPlayback: report => ipcRenderer.send("app:playbackReport", report),
  onPlaybackCommand: fn => listen("earshot:playback", fn),
  onDictation: fn => listen("earshot:dictation", fn),
  onChange: fn => listen("earshot:changed", () => fn()),
} as EarshotApi);
