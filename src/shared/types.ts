export type SessionStatus = "recording" | "complete" | "incomplete";
export type JobStatus = "idle" | "running" | "canceling" | "canceled" | "done" | "failed";
export type PermissionState = "undetermined" | "granted" | "denied";
export type Track = "you" | "other";
export type RealtimeStatus = "connecting" | "connected" | "disconnected" | "reconnecting";
export type RealtimeFailureCategory =
  | "transport" | "ready-timeout" | "provider-timeout" | "server" | "rate-limit"
  | "auth" | "quota" | "invalid-request" | "provider" | "task-finished";
export type RealtimeTrackConnection = {
  status: RealtimeStatus;
  attempt: number;
  category?: RealtimeFailureCategory;
  retryDelayMs?: number;
};
export type RealtimeConnectionDetail = { tracks: Record<Track, RealtimeTrackConnection> };
export type CapturePhase = "idle" | "starting" | "recording" | "stopping" | "finalize_failed";

export type PlaybackStatus = "loading" | "playing" | "paused" | "ended" | "error";
export type PlaybackState = {
  sessionId: string;
  title: string;
  status: PlaybackStatus;
  positionSec: number;
  durationSec: number;
  rate: number;
  warning?: string;
  error?: string;
};
export type PlaybackCommand = {
  id: number;
  token: string;
  action: "load" | "pause" | "resume" | "seek" | "stop" | "rate";
  url?: string;
  positionSec?: number;
  resume?: boolean;
  rate?: number;
};
export type PlaybackReport = {
  token: string;
  commandId: number;
  status: PlaybackStatus | "idle";
  positionSec: number;
  ack?: boolean;
  rate?: number;
  error?: string;
};

export type SessionJobs = {
  waiting?: boolean;
  live: JobStatus;
  refined: JobStatus;
  speakers: JobStatus;
  failedReason?: string;
  speakersFailReason?: string;
};

export type DictationDocument = {
  text: string;
  rawText: string;
  asrModel: string;
  polishModel?: string;
  warning?: string;
};

export type TurnCorrectionMeta = {
  revision: string;
  originalText: string;
  originalSpeaker: string;
  edited: boolean;
  speakerOverridden: boolean;
  canUndo: boolean;
};
export type TurnCorrectionInput = { sessionId: string; turnId: string; revision: string };
export type CorrectTurnInput = TurnCorrectionInput & { text: string; speaker: string };
export type TranscriptSearchInput = { query: string; limit?: number };
export type TranscriptSearchHit = {
  sessionId: string;
  sessionTitle: string;
  turnId: string | null;
  tStartMs: number | null;
  snippet: string;
  revision?: string;
  speaker?: string;
};
export type TranscriptSearchResult =
  | { ok: true; hits: TranscriptSearchHit[]; truncated: boolean }
  | { ok: false; error: string };
export type Bookmark = { id: string; tStartMs: number; label: string };
export type AddBookmarkInput = { sessionId: string; tStartMs: number; label?: string };
export type DeleteBookmarkInput = { sessionId: string; bookmarkId: string };

export type SessionSummary = {
  kind?: "recording" | "dictation";
  id: string;
  title: string;
  titleSource?: "default" | "manual" | "auto";
  titleRevision?: number;
  startedAt: string;
  durationSec: number;
  status: SessionStatus;
  jobs: SessionJobs;
};

export type TranscriptTurn = {
  id: string;
  track: Track;
  speaker: string;
  tStartMs: number;
  tEndMs?: number;
  text: string;
  partial?: boolean;
  correction?: TurnCorrectionMeta;
};

export type SessionDetail = SessionSummary & {
  bookmarks?: Bookmark[];
  transcriptToolsError?: string;
  voiceRegistrations?: {
    name: string;
    status: "pending" | "running" | "remembered" | "insufficient" | "conflicting" | "unavailable" | "stale";
  }[];
  dictation?: DictationDocument;
  endedAt: string | null;
  turns: TranscriptTurn[];
  people: string[];
};

export type RecordingLive = {
  sessionId: string;
  elapsedSec: number;
  glanceVisible: boolean;
  connection?: RealtimeStatus;
  connectionDetail?: RealtimeConnectionDetail;
  storageWarning?: string;
  phase?: CapturePhase;
  turns: TranscriptTurn[];
};

export const DICTATION_MODELS = [
  { id: "qwen-audio-3.1-asr-flash-streaming", label: "Qwen Audio 3.1 ASR", price: "按 Token 计费，输入约 ¥6 / 百万 Token" },
  { id: "qwen-audio-3.0-asr-flash-streaming", label: "Qwen Audio 3.0 ASR", price: "按录音时长计费，约 ¥1.19 / 小时" },
  { id: "qwen3-asr-flash-realtime", label: "Qwen3 ASR", price: "按录音时长计费，约 ¥1.19 / 小时" },
] as const;
export const POLISH_MODELS = [
  { id: "off", label: "关闭" },
  { id: "qwen3.8-flash", label: "Qwen3.8 Flash" },
  { id: "qwen3.7-flash", label: "Qwen3.7 Flash" },
  { id: "qwen3.7-plus", label: "Qwen3.7 Plus" },
] as const;
export type ModelPrefs = {
  asr: (typeof DICTATION_MODELS)[number]["id"];
  polish: (typeof POLISH_MODELS)[number]["id"];
};
export const DEFAULT_MODELS: ModelPrefs = { asr: "qwen-audio-3.1-asr-flash-streaming", polish: "off" };

export type DictationPhase = "idle" | "preparing" | "listening" | "transcribing" | "result" | "error" | "success";
export type DictationState = {
  phase: DictationPhase;
  text: string;
  message: string;
  startedAt: number | null;
  level: number;
  retryable: boolean;
  resultKind?: "preview" | "delivery-failed" | "delivery-unconfirmed" | "delivery-canceled" | "save-failed" | "clipboard-warning";
};
export type ShortcutPrefs = {
  enabled: boolean;
  meeting: string;
  dictation: string;
  delivery: "direct" | "preview";
  wechatCompatibility?: boolean;
  models?: ModelPrefs;
};
export type ShortcutStatus = { prefs: ShortcutPrefs; error?: string; accessibility: boolean; holdAvailable: boolean };
export const DEFAULT_SHORTCUTS: ShortcutPrefs = {
  enabled: true, meeting: "Control+Alt+R", dictation: "Alt+Space", delivery: "direct", wechatCompatibility: false,
};

export const AUTO_TITLE_MODEL = "qwen-flash";
export const AUTO_TITLE_MIN_SECONDS = 60;
export const AUTO_TITLE_MIN_CHARACTERS = 200;
export const AUTO_TITLE_MAX_INPUT_CHARACTERS = 6000;
export const AUTO_TITLE_MAX_CHARACTERS = 24;
export const AUTO_TITLE_MAX_OUTPUT_TOKENS = 64;

export const HOTWORD_LIMIT = 200;
export type HotwordStatus = {
  words: string[];
  updatedAt: number | null;
  sync: "empty" | "pending" | "ready" | "error";
  message?: string;
  models: { model: string; label: string; supported: boolean; ready: boolean }[];
};

export type UsagePeriod = "today" | "month" | "all";
export type UsageKind = "file-asr" | "realtime-asr" | "dictation-asr" | "polish" | "session-title";
export type UsageEvent = {
  id: string;
  at: number;
  model: string;
  kind: UsageKind;
  audioSeconds?: number;
  inputTokens?: number;
  outputTokens?: number;
  measurement: "provider" | "local";
  outcome?: "succeeded" | "uncertain";
};
export type UsageRecord = Omit<UsageEvent, "outcome"> & { outcome: "succeeded" | "uncertain"; estimatedCny: number | null };
export type UsageSummary = {
  period: UsagePeriod;
  since: number;
  updatedAt: number;
  trackingSince: number;
  requests: number;
  audioSeconds: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCny: number;
  unpricedRequests: number;
  localMeasuredRequests: number;
  unconfirmedRequests: number;
  records: UsageRecord[];
  rows: {
    model: string;
    requests: number;
    audioSeconds: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCny: number;
    unpricedRequests: number;
  }[];
  actualBilling: "unavailable";
  balanceCny: null;
  billingReason: string;
  pricingDate: string;
  retentionDays: number;
  capped: boolean;
  error?: string;
};

export type AppSnapshot = {
  audioImport?: { phase: "choosing" | "decoding" | "saving"; percent?: number; message: string };
  dictation?: DictationState;
  shortcuts?: ShortcutStatus;
  hasApiKey: boolean;
  autoDiarize: boolean;
  autoTitle?: boolean;
  sharedMicrophone?: boolean;
  permissions: { microphone: PermissionState; screen: PermissionState };
  recording: RecordingLive | null;
  playingSessionId: string | null;
  playback?: PlaybackState | null;
  capturePhase?: CapturePhase;
  sessions: SessionSummary[];
  selectedId: string | null;
  selected: SessionDetail | null;
  libraryRequest?: number;
  settingsRequest?: number;
  deletions?: { sessionId: string; title: string; expiresAt: number; error?: string }[];
};

export type SaveKeyResult = { ok: true } | { ok: false; error: string };
export type ActionCode = "no_key" | "no_mic" | "no_screen" | "busy";
export type ActionResult = { ok: true } | { ok: false; error: string; code?: ActionCode };
export type CopyTranscriptInput = { sessionId: string; kind: "agent" | "text" };
export type ExportFormat = "json" | "txt";
export type ExportTranscriptInput = { sessionId: string; format: ExportFormat };
export type ExportTranscriptResult =
  | { ok: true; canceled: boolean; saved?: { path: string; id: string } }
  | { ok: false; error: string };
export type RenameSpeakerInput = { sessionId: string; from: string; to: string };
export type RenameSpeakerResult = ActionResult & { undoId?: string; expiresAt?: number; changedTurns?: number };
export type RenameSessionInput = { sessionId: string; title: string };
export type RetryJobInput = { sessionId: string; job: "refined" | "speakers" };
export type PrivacyPane = "microphone" | "screen";

export type EarshotApi = {
  searchTranscripts: (input: TranscriptSearchInput) => Promise<TranscriptSearchResult>;
  correctTurn: (input: CorrectTurnInput) => Promise<ActionResult>;
  undoTurnCorrection: (input: TurnCorrectionInput) => Promise<ActionResult>;
  resetTurnCorrection: (input: TurnCorrectionInput) => Promise<ActionResult>;
  addBookmark: (input: AddBookmarkInput) => Promise<ActionResult>;
  deleteBookmark: (input: DeleteBookmarkInput) => Promise<ActionResult>;
  hotwordStatus: () => Promise<HotwordStatus>;
  saveHotwords: (text: string) => Promise<HotwordStatus>;
  syncHotwords: () => Promise<HotwordStatus>;
  usageSummary: (period?: UsagePeriod) => Promise<UsageSummary>;
  openBilling: () => Promise<void>;
  importAudio: () => Promise<{ ok: true; canceled?: boolean; sessionId?: string } | { ok: false; error: string }>;
  cancelAudioImport: () => Promise<void>;
  setPlaybackRate: (rate: number) => Promise<ActionResult>;
  dictationSnapshot: () => Promise<DictationState>;
  onDictation: (fn: (state: DictationState) => void) => () => void;
  beginDictation: () => Promise<ActionResult>;
  endDictation: () => Promise<void>;
  cancelDictation: () => Promise<void>;
  retryDictation: () => Promise<ActionResult>;
  insertDictation: () => Promise<ActionResult>;
  copyDictation: () => Promise<ActionResult>;
  setShortcutCapture: (active: boolean) => Promise<ActionResult>;
  saveShortcuts: (input: ShortcutPrefs) => Promise<ActionResult>;
  requestAccessibility: () => Promise<void>;
  snapshot: () => Promise<AppSnapshot>;
  saveKey: (key: string) => Promise<SaveKeyResult>;
  requestMic: () => Promise<ActionResult>;
  requestScreen: () => Promise<ActionResult>;
  openPrivacy: (pane: PrivacyPane) => Promise<void>;
  openKeyPage: () => Promise<void>;
  start: () => Promise<ActionResult>;
  stop: () => Promise<ActionResult>;
  retryRealtime: () => Promise<ActionResult>;
  selectSession: (id: string) => Promise<void>;
  setAutoDiarize: (on: boolean) => Promise<void>;
  setAutoTitle: (on: boolean) => Promise<ActionResult>;
  setSharedMicrophone: (on: boolean) => Promise<void>;
  renameSpeaker: (input: RenameSpeakerInput) => Promise<RenameSpeakerResult>;
  undoSpeakerRename: (id: string) => Promise<ActionResult>;
  renameSession: (input: RenameSessionInput) => Promise<ActionResult>;
  deleteSession: (id: string) => Promise<ActionResult>;
  undoDeleteSession: (id: string) => Promise<ActionResult>;
  revealSession: (id: string) => Promise<ActionResult>;
  retryJob: (input: RetryJobInput) => Promise<ActionResult>;
  cancelJob: (sessionId: string) => Promise<ActionResult>;
  hideGlance: () => Promise<void>;
  showGlance: () => Promise<void>;
  showLibrary: () => Promise<void>;
  playSession: (id: string) => Promise<ActionResult>;
  pausePlayback: (sessionId?: string) => Promise<ActionResult>;
  resumePlayback: () => Promise<ActionResult>;
  seekPlayback: (input: { sessionId: string; positionSec: number; resume?: boolean }) => Promise<ActionResult>;
  stopPlayback: () => Promise<ActionResult>;
  playbackHost: (ready: boolean) => Promise<void>;
  reportPlayback: (report: PlaybackReport) => void;
  onPlaybackCommand: (fn: (command: PlaybackCommand) => void) => () => void;
  copyTranscript: (input: CopyTranscriptInput) => Promise<ActionResult>;
  exportTranscript: (input: ExportTranscriptInput) => Promise<ExportTranscriptResult>;
  revealExport: (id: string) => Promise<ActionResult>;
  onChange: (fn: () => void) => () => void;
};

export function shortcutLabel(value: string): string {
  return value
    .replaceAll("Control+", "⌃")
    .replaceAll("Command+", "⌘")
    .replaceAll("Alt+", "⌥")
    .replaceAll("Shift+", "⇧")
    .replace("Space", " 空格");
}

const ACCEL_KEYS: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`",
};

export function normalizeShortcut(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 100) return null;
  const parts = raw.split("+");
  const key = parts.pop() ?? "";
  const modifiers = ["Command", "Control", "Alt", "Shift"];
  if (new Set(parts).size !== parts.length || parts.some(part => !modifiers.includes(part))) return null;
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|20)|Space|Tab|Enter|Backspace|Delete|Up|Down|Left|Right|Home|End|PageUp|PageDown|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote)$/.test(key)) return null;
  if (!/^F\d+$/.test(key) && !parts.some(part => part !== "Shift")) return null;
  return [...modifiers.filter(mod => parts.includes(mod)), key].join("+");
}

export function shortcutFromEvent(event: {
  code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean;
}): string | null {
  const key = event.code.replace(/^Key|^Digit/, "").replace(/^Arrow/, "");
  const parts = [
    event.metaKey ? "Command" : "",
    event.ctrlKey ? "Control" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
    key,
  ].filter(Boolean);
  return normalizeShortcut(parts.join("+"));
}

export function electronAccelerator(value: string): string {
  const parts = value.split("+");
  const last = parts[parts.length - 1]!;
  parts[parts.length - 1] = ACCEL_KEYS[last] ?? last;
  return parts.join("+");
}

export function normalizeHotwords(value: unknown): string[] {
  if (typeof value !== "string" || value.length > 30_000) throw new Error("热词内容无效");
  const words = [...new Set(value.split(/[\n,，;；]/u).map(word => word.trim().replace(/\s+/gu, " ")).filter(Boolean))];
  if (words.length > HOTWORD_LIMIT) throw new Error(`最多保存 ${HOTWORD_LIMIT} 个热词`);
  if (words.some(word => /[\u0000-\u001f\u007f]/u.test(word) || word.length > 100
    || (/[^\x00-\x7f]/u.test(word) ? [...word].length > 15 : word.split(" ").length > 7))) {
    throw new Error("含中文的热词最多 15 个字，英文最多 7 个单词、100 个字符");
  }
  return words;
}
