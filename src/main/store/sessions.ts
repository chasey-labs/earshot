import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AUTO_TITLE_MAX_CHARACTERS,
  type ActionResult, type DictationDocument, type JobStatus, type RenameSpeakerInput,
  type SessionDetail, type SessionJobs, type SessionStatus, type SessionSummary, type TranscriptSearchResult,
} from "../../shared/types.ts";
import { refreshSharedTranscript } from "../share.ts";
import { readRegistrations } from "../voiceprint/registration.ts";
import { writeJson } from "./json.ts";
import { parseLiveJsonl, parseRefinedJson, sessionTranscript } from "./transcript.ts";
import { changeBookmark, changeTurn, readBookmarks, readCorrectedTurns, searchSessions, type SearchCandidate } from "./transcript-tools.ts";
import { repairSessionWavs, sessionDurationSec, sessionHasWavBody } from "./wav.ts";

export type SessionDocument = {
  schema_version: 1;
  kind?: "recording" | "dictation";
  dictation?: DictationDocument;
  id: string;
  title: string;
  titleSource?: "default" | "manual" | "auto";
  titleRevision?: number;
  autoTitle?: { state: "pending" | "attempted" | "applied" | "skipped"; requestId?: string };
  startedAt: string;
  endedAt: string | null;
  durationSec: number;
  status: SessionStatus;
  autoDiarize?: boolean;
  sharedMicrophone?: boolean;
  audio: { sampleRate: 16000; channels: 1; codec: "pcm_s16le" };
  tracks: { microphone: boolean; system: boolean };
  jobs: {
    live: JobStatus;
    refined: { status: JobStatus; current: string | null; reason?: string };
    speakers: { status: JobStatus; current: string | null; reason?: string };
  };
};

export type Prefs = { autoDiarize: boolean; autoTitle?: boolean; sharedMicrophone?: boolean };

const DEFAULT_PREFS: Prefs = { autoDiarize: true, autoTitle: false };
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_DETAIL_CACHE = 32;

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

function fileStamp(path: string): string {
  try { const st = statSync(path); return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`; } catch { return "missing"; }
}

function asDocument(raw: unknown): SessionDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Partial<SessionDocument>;
  if (typeof row.id !== "string" || typeof row.startedAt !== "string") return null;
  const job = (slot?: { status?: JobStatus; current?: string | null; reason?: string }) => ({
    status: slot?.status ?? "idle",
    current: slot && "current" in slot ? slot.current ?? null : null,
    ...(typeof slot?.reason === "string" ? { reason: slot.reason } : {}),
  });
  return {
    schema_version: 1,
    ...(row.kind === "dictation" && row.dictation && typeof row.dictation.text === "string" && typeof row.dictation.rawText === "string"
      ? { kind: "dictation" as const, dictation: row.dictation } : {}),
    id: row.id,
    title: typeof row.title === "string" ? row.title : "新的会话",
    ...(["default", "manual", "auto"].includes(row.titleSource ?? "") && Number.isSafeInteger(row.titleRevision) && row.titleRevision! >= 0
      ? { titleSource: row.titleSource, titleRevision: row.titleRevision } : {}),
    ...(row.autoTitle && ["pending", "attempted", "applied", "skipped"].includes(row.autoTitle.state)
      ? { autoTitle: { state: row.autoTitle.state, ...(typeof row.autoTitle.requestId === "string" ? { requestId: row.autoTitle.requestId } : {}) } } : {}),
    startedAt: row.startedAt,
    endedAt: typeof row.endedAt === "string" ? row.endedAt : null,
    durationSec: typeof row.durationSec === "number" ? row.durationSec : 0,
    status: row.status === "complete" || row.status === "incomplete" || row.status === "recording" ? row.status : "incomplete",
    ...(typeof row.autoDiarize === "boolean" ? { autoDiarize: row.autoDiarize } : {}),
    ...(typeof row.sharedMicrophone === "boolean" ? { sharedMicrophone: row.sharedMicrophone } : {}),
    audio: { sampleRate: 16000, channels: 1, codec: "pcm_s16le" },
    tracks: { microphone: row.tracks?.microphone !== false, system: row.tracks?.system !== false },
    jobs: {
      live: row.jobs?.live === "running" || row.jobs?.live === "done" || row.jobs?.live === "failed" ? row.jobs.live : "idle",
      refined: job(row.jobs?.refined),
      speakers: job(row.jobs?.speakers),
    },
  };
}

function toJobs(doc: SessionDocument): SessionJobs {
  const { live, refined, speakers } = doc.jobs;
  return {
    live, refined: refined.status, speakers: speakers.status,
    ...([refined, speakers].some(j => j.status === "running" && j.reason === "等待处理") ? { waiting: true } : {}),
    ...(refined.status === "failed" && refined.reason ? { failedReason: refined.reason } : {}),
    ...(speakers.status === "failed" && speakers.reason ? { speakersFailReason: speakers.reason } : {}),
  };
}

function toSummary(doc: SessionDocument): SessionSummary {
  return {
    ...(doc.kind === "dictation" ? { kind: "dictation" as const } : {}),
    id: doc.id, title: doc.title,
    ...(doc.titleSource ? { titleSource: doc.titleSource, titleRevision: doc.titleRevision } : {}),
    startedAt: doc.startedAt, durationSec: doc.durationSec, status: doc.status, jobs: toJobs(doc),
  };
}

/** Legacy names remain readable, but an ID is always one bounded directory component. */
export function isSessionId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function createSessionStore(rootDir: string) {
  const sessionsRoot = join(rootDir, "sessions");
  const prefsFile = join(rootDir, "prefs.json");
  const peopleFile = join(rootDir, "people.json");
  let listed: SessionDocument[] | null = null;
  let prefsCache: { stamp: string; value: Prefs } | null = null;
  let peopleCache: { stamp: string; value: string[] } | null = null;
  const details = new Map<string, { detail: SessionDetail; live: string }>();
  const bookmarkStates = new Map<string, { stamp: string; value: Pick<SessionDetail, "bookmarks" | "transcriptToolsError"> }>();

  const ensure = () => mkdirSync(sessionsRoot, { recursive: true });
  const forgetListed = () => { listed = null; };
  const forgetDetails = (id?: string) => {
    if (id) { details.delete(id); bookmarkStates.delete(id); }
    else { details.clear(); bookmarkStates.clear(); }
  };
  function sessionDir(id: string): string {
    if (!isSessionId(id)) throw new Error("无效的会话标识");
    return join(sessionsRoot, id);
  }
  const sessionFile = (id: string) => join(sessionDir(id), "session.json");
  const namesFile = (id: string) => join(sessionDir(id), "names.json");
  const artifactFor = (doc: SessionDocument | null) => JSON.stringify([doc?.jobs.refined.current, doc?.jobs.speakers.current]);

  function readBookmarkState(id: string): Pick<SessionDetail, "bookmarks" | "transcriptToolsError"> {
    const dir = sessionDir(id);
    const stamp = fileStamp(join(dir, "bookmarks.json"));
    const cached = bookmarkStates.get(id);
    if (cached?.stamp === stamp) return cached.value;
    let value: Pick<SessionDetail, "bookmarks" | "transcriptToolsError">;
    try { value = { bookmarks: readBookmarks(dir) }; }
    catch { value = { bookmarks: [], transcriptToolsError: "标记记录无法读取；原文件已保留。" }; }
    if (bookmarkStates.size >= MAX_DETAIL_CACHE) bookmarkStates.delete(bookmarkStates.keys().next().value!);
    bookmarkStates.set(id, { stamp, value });
    return value;
  }

  function liveKey(id: string, doc: SessionDocument): string {
    const dir = sessionDir(id);
    return ["live.jsonl", "names.json", "corrections.json", "bookmarks.json", doc.jobs.refined.current]
      .map(file => (file ? `${file}:${fileStamp(join(dir, file))}` : "")).join("|");
  }

  function readPrefs(): Prefs {
    const stamp = fileStamp(prefsFile);
    if (prefsCache?.stamp === stamp) return { ...prefsCache.value };
    let value: Prefs = { ...DEFAULT_PREFS };
    if (stamp !== "missing") {
      try {
        const raw = readJson(prefsFile) as Partial<Prefs>;
        value = {
          autoDiarize: raw.autoDiarize !== false,
          autoTitle: raw.autoTitle === true,
          ...(typeof raw.sharedMicrophone === "boolean" ? { sharedMicrophone: raw.sharedMicrophone } : {}),
        };
      } catch { /* fall back to defaults */ }
    }
    prefsCache = { stamp, value };
    return { ...value };
  }

  function savePrefs(next: Prefs): void {
    ensure();
    writeJson(prefsFile, next);
    prefsCache = null;
  }

  const setAutoDiarize = (on: boolean) => savePrefs({ ...readPrefs(), autoDiarize: on });
  const setSharedMicrophone = (on: boolean) => savePrefs({ ...readPrefs(), sharedMicrophone: on });

  function setAutoTitle(on: boolean): void {
    ensure();
    const prefs = readPrefs();
    if (on && prefs.autoTitle) return;
    if (!on) savePrefs({ ...prefs, autoTitle: false });
    // Clear pending recordings before enabling so prior canceled/read-only sessions are never enrolled.
    for (const doc of listDocuments()) {
      if (doc.autoTitle?.state === "pending") writeSession({ ...doc, autoTitle: { state: "skipped" } });
    }
    if (on) savePrefs({ ...prefs, autoTitle: true });
  }

  function readPeople(): string[] {
    const stamp = fileStamp(peopleFile);
    if (peopleCache?.stamp === stamp) return [...peopleCache.value];
    let value: string[] = [];
    if (stamp !== "missing") {
      try {
        const raw = readJson(peopleFile);
        if (Array.isArray(raw)) value = raw.filter((n): n is string => typeof n === "string" && n.trim().length > 0);
      } catch { /* corrupt people.json */ }
    }
    peopleCache = { stamp, value };
    return [...value];
  }

  function writePeople(names: string[]): void {
    ensure();
    writeJson(peopleFile, names);
    peopleCache = null;
    forgetDetails();
  }

  function readNames(id: string, doc?: SessionDocument | null): Record<string, string> {
    const path = namesFile(id);
    if (!existsSync(path)) return {};
    try {
      let raw = readJson(path);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      if ("schema_version" in raw && raw.schema_version === 2) {
        const binding = raw as { artifact?: unknown; names?: unknown };
        if (binding.artifact !== artifactFor(doc === undefined ? readSession(id) : doc)) return {};
        raw = binding.names;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      }
      const out: Record<string, string> = {};
      for (const [from, to] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof to === "string" && to.trim()) out[from] = to;
      }
      return out;
    } catch { return {}; }
  }

  function writeSession(doc: SessionDocument): void {
    mkdirSync(sessionDir(doc.id), { recursive: true });
    writeJson(sessionFile(doc.id), doc);
    forgetListed();
    forgetDetails(doc.id);
    refreshSharedTranscript(sessionDir(doc.id), () => getDetail(doc.id));
  }

  function readSession(id: string): SessionDocument | null {
    if (!isSessionId(id)) return null;
    const path = sessionFile(id);
    if (!existsSync(path)) return null;
    try { return asDocument(readJson(path)); } catch { return null; }
  }

  function listDocuments(): SessionDocument[] {
    if (listed) return listed;
    ensure();
    const rows: SessionDocument[] = [];
    for (const id of readdirSync(sessionsRoot)) {
      if (!isSessionId(id)) continue;
      const path = sessionFile(id);
      if (!existsSync(path)) continue;
      try { const doc = asDocument(readJson(path)); if (doc) rows.push(doc); } catch { /* skip corrupt folder */ }
    }
    listed = rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return listed;
  }

  const listSummaries = (): SessionSummary[] => listDocuments().map(toSummary);

  function transcriptSource(doc: SessionDocument, names = readNames(doc.id, doc)) {
    const dir = sessionDir(doc.id);
    return {
      sessionId: doc.id, dir,
      artifact: JSON.stringify([doc.kind ?? "recording", doc.jobs.refined.current, doc.jobs.speakers.current]),
      turns: doc.kind === "dictation" && doc.dictation
        ? [{ id: "dictation", track: "you" as const, speaker: "你", tStartMs: 0, text: doc.dictation.text }]
        : sessionTranscript(dir, doc.jobs.refined.current, {}),
      names,
    };
  }

  function getDetail(id: string): SessionDetail | null {
    const doc = readSession(id);
    if (!doc) return null;
    const live = liveKey(id, doc);
    const cached = details.get(id);
    if (cached && cached.live === live) {
      details.delete(id);
      details.set(id, cached);
      return cached.detail;
    }
    const names = readNames(id, doc);
    const corrected = readCorrectedTurns(transcriptSource(doc, names));
    const bookmarkState = readBookmarkState(id);
    const toolsError = [corrected.error, bookmarkState.transcriptToolsError].filter(Boolean).join(" ");
    const people = [...new Set([...readPeople(), ...Object.values(names)])];
    const binding = artifactFor(doc);
    const detail: SessionDetail = {
      ...toSummary(doc),
      endedAt: doc.endedAt,
      turns: corrected.turns,
      bookmarks: bookmarkState.bookmarks ?? [],
      ...(toolsError ? { transcriptToolsError: toolsError } : {}),
      ...(doc.dictation ? { dictation: { ...doc.dictation, text: corrected.turns[0]?.text ?? doc.dictation.text } } : {}),
      people: doc.kind === "dictation" ? [] : people,
      voiceRegistrations: Object.entries(readRegistrations(sessionDir(id)))
        .filter(([root, record]) => record.artifact === binding && names[root] === record.name)
        .map(([, record]) => ({ name: record.name, status: record.status })),
    };
    if (details.size >= MAX_DETAIL_CACHE) details.delete(details.keys().next().value!);
    details.set(id, { detail, live });
    return detail;
  }

  function correctTranscriptTurn(raw: unknown, action: "correct" | "undo" | "reset"): ActionResult {
    const id = raw && typeof raw === "object" ? (raw as { sessionId?: unknown }).sessionId : undefined;
    const doc = isSessionId(id) ? readSession(id) : null;
    if (!doc) return { ok: false, error: "找不到这场会" };
    const result = changeTurn(transcriptSource(doc), raw, action);
    if (result.ok) {
      forgetDetails(doc.id);
      refreshSharedTranscript(sessionDir(doc.id), () => getDetail(doc.id));
    }
    return result;
  }

  function bookmarkAction(raw: unknown, action: "add" | "delete"): ActionResult {
    const id = raw && typeof raw === "object" ? (raw as { sessionId?: unknown }).sessionId : undefined;
    const doc = isSessionId(id) ? readSession(id) : null;
    if (!doc) return { ok: false, error: "找不到这场会" };
    if (doc.kind === "dictation") return { ok: false, error: "这条记录没有可标记的录音" };
    const maxTimeMs = doc.status === "recording" ? Math.max(0, Date.now() - Date.parse(doc.startedAt)) : Math.max(0, Math.round(doc.durationSec * 1000));
    const result = changeBookmark(sessionDir(doc.id), raw, action, maxTimeMs);
    if (result.ok) forgetDetails(doc.id);
    return result;
  }

  function searchTranscripts(raw: unknown): TranscriptSearchResult {
    function* candidates(): Iterable<SearchCandidate> {
      for (const doc of listDocuments()) {
        const dir = sessionDir(doc.id);
        const artifact = JSON.stringify([doc.kind ?? "recording", doc.jobs.refined.current, doc.jobs.speakers.current]);
        const isDictation = doc.kind === "dictation" && Boolean(doc.dictation);
        yield {
          id: doc.id, title: doc.title, dir, artifact,
          loadRaw: isDictation ? undefined : () => {
            const refinedPath = doc.jobs.refined.current ? join(dir, doc.jobs.refined.current) : "";
            if (refinedPath && existsSync(refinedPath)) {
              const rawText = readFileSync(refinedPath, "utf8");
              return { raw: rawText, parse: () => parseRefinedJson(rawText) };
            }
            const livePath = join(dir, "live.jsonl");
            if (!existsSync(livePath)) return null;
            const rawText = readFileSync(livePath, "utf8");
            return { raw: rawText, parse: () => parseLiveJsonl(rawText) };
          },
          loadTurns: () => {
            const src = transcriptSource(doc);
            return { turns: src.turns, names: src.names };
          },
        };
      }
    }
    return searchSessions(raw, candidates());
  }

  function createRecording(): SessionDocument {
    ensure();
    const started = new Date();
    const prefs = readPrefs();
    const clock = `${String(started.getHours()).padStart(2, "0")}:${String(started.getMinutes()).padStart(2, "0")}`;
    const doc: SessionDocument = {
      schema_version: 1, id: randomUUID(),
      title: `${started.getMonth() + 1}月${started.getDate()}日 ${clock} 的录音`,
      titleSource: "default", titleRevision: 0,
      ...(prefs.autoTitle ? { autoTitle: { state: "pending" as const } } : {}),
      startedAt: started.toISOString(), endedAt: null, durationSec: 0, status: "recording",
      autoDiarize: prefs.autoDiarize,
      ...(prefs.sharedMicrophone ? { sharedMicrophone: true } : {}),
      audio: { sampleRate: 16000, channels: 1, codec: "pcm_s16le" },
      tracks: { microphone: true, system: true },
      jobs: { live: "running", refined: { status: "idle", current: null }, speakers: { status: "idle", current: null } },
    };
    writeSession(doc);
    return doc;
  }

  function saveDictation(input: { id: string; startedAt: number; durationSec: number; result: DictationDocument }): void {
    if (!UUID_RE.test(input.id) || !input.result.text.trim()) throw new Error("无效的语音输入记录");
    const existing = readSession(input.id);
    if (existing && existing.kind !== "dictation") throw new Error("会话类型不匹配");
    writeSession({
      schema_version: 1, id: input.id, kind: "dictation", dictation: { ...input.result },
      title: existing?.title ?? Array.from(input.result.text.replace(/\s+/g, " ").trim()).slice(0, 24).join(""),
      startedAt: new Date(input.startedAt).toISOString(), endedAt: new Date().toISOString(), durationSec: input.durationSec, status: "complete",
      audio: { sampleRate: 16000, channels: 1, codec: "pcm_s16le" }, tracks: { microphone: false, system: false },
      jobs: { live: "done", refined: { status: "idle", current: null }, speakers: { status: "idle", current: null } },
    });
  }

  function renameSession(raw: unknown): ActionResult {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "无效的会话名称" };
    const { sessionId, title: input } = raw as { sessionId?: unknown; title?: unknown };
    if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) return { ok: false, error: "找不到这场会" };
    if (typeof input !== "string") return { ok: false, error: "无效的会话名称" };
    const title = input.trim();
    if (!title) return { ok: false, error: "名称不能为空" };
    if (Array.from(title).length > 80) return { ok: false, error: "名称最多 80 个字符" };
    if (/[\u0000-\u001f\u007f]/.test(title)) return { ok: false, error: "名称不能包含换行或控制字符" };
    const doc = readSession(sessionId);
    if (!doc) return { ok: false, error: "找不到这场会" };
    try {
      writeSession({
        ...doc, title, titleSource: "manual", titleRevision: (doc.titleRevision ?? 0) + 1,
        ...(doc.autoTitle?.state === "pending" ? { autoTitle: { state: "skipped" } } : {}),
      });
      return { ok: true };
    } catch { return { ok: false, error: "名称没能保存，请重试" }; }
  }

  const autoTitleMatches = (doc: SessionDocument | null, revision: number, artifact: string): doc is SessionDocument =>
    Boolean(doc && doc.kind !== "dictation" && doc.status !== "recording" && doc.endedAt
      && doc.titleSource === "default" && doc.titleRevision === revision
      && doc.jobs.refined.status === "done" && doc.jobs.refined.current === artifact && readPrefs().autoTitle);

  function beginAutoTitle(id: string, revision: number, artifact: string, requestId: string): boolean {
    const doc = readSession(id);
    if (!autoTitleMatches(doc, revision, artifact) || doc.autoTitle?.state !== "pending") return false;
    writeSession({ ...doc, autoTitle: { state: "attempted", requestId } });
    return true;
  }

  function applyAutoTitle(id: string, input: { revision: number; artifact: string; requestId: string; title: string }): boolean {
    const doc = readSession(id);
    if (!autoTitleMatches(doc, input.revision, input.artifact) || doc.autoTitle?.state !== "attempted" || doc.autoTitle.requestId !== input.requestId) return false;
    const title = input.title.trim();
    if (!title || Array.from(title).length > AUTO_TITLE_MAX_CHARACTERS || /[\u0000-\u001f\u007f\u2028\u2029]/.test(title)) return false;
    writeSession({ ...doc, title, titleSource: "auto", titleRevision: input.revision + 1, autoTitle: { state: "applied", requestId: input.requestId } });
    return true;
  }

  function skipAutoTitle(id: string): void {
    const doc = readSession(id);
    if (doc?.autoTitle?.state === "pending") writeSession({ ...doc, autoTitle: { state: "skipped" } });
  }

  function finalize(id: string, status: "complete" | "incomplete", extra?: { durationSec?: number; endedAt?: string; live?: JobStatus }): SessionDocument | null {
    const doc = readSession(id);
    if (!doc) return null;
    doc.status = status;
    doc.endedAt = extra?.endedAt ?? new Date().toISOString();
    if (typeof extra?.durationSec === "number") doc.durationSec = extra.durationSec;
    if (extra?.live) doc.jobs.live = extra.live;
    else if (doc.jobs.live === "running") doc.jobs.live = "done";
    writeSession(doc);
    return doc;
  }

  function patchJobs(id: string, patch: {
    live?: JobStatus;
    refined?: { status?: JobStatus; current?: string | null; reason?: string | null };
    speakers?: { status?: JobStatus; current?: string | null; reason?: string | null };
  }): SessionDocument | null {
    const doc = readSession(id);
    if (!doc) return null;
    if (patch.live) doc.jobs.live = patch.live;
    for (const key of ["refined", "speakers"] as const) {
      const update = patch[key];
      if (!update) continue;
      if (update.status) doc.jobs[key].status = update.status;
      if ("current" in update) doc.jobs[key].current = update.current ?? null;
      if ("reason" in update) {
        if (update.reason) doc.jobs[key].reason = update.reason;
        else delete doc.jobs[key].reason;
      }
    }
    writeSession(doc);
    return doc;
  }

  function nextArtifact(id: string, prefix: "refined" | "speakers"): string {
    let n = 1;
    while (existsSync(join(sessionDir(id), `${prefix}-v${n}.json`))) n += 1;
    return `${prefix}-v${n}.json`;
  }

  function recoverOrphans(): string[] {
    const ids: string[] = [];
    for (const doc of listDocuments()) {
      if (doc.status !== "recording") continue;
      const dir = sessionDir(doc.id);
      repairSessionWavs(dir);
      finalize(doc.id, "incomplete", { durationSec: sessionDurationSec(dir, 0) });
      ids.push(doc.id);
    }
    return ids;
  }

  function discardEmptyRecording(id: string): boolean {
    const dir = sessionDir(id);
    if (sessionHasWavBody(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    forgetListed();
    forgetDetails(id);
    return true;
  }

  function writeNames(id: string, names: Record<string, string>): void {
    const doc = readSession(id);
    if (!doc) throw new Error("Session not found");
    writeJson(namesFile(id), { schema_version: 2, artifact: artifactFor(doc), names });
    forgetDetails(id);
    refreshSharedTranscript(sessionDir(id), () => getDetail(id));
  }

  function renameSpeaker(input: RenameSpeakerInput): ActionResult {
    const from = input.from.trim();
    const to = input.to.trim();
    if (!from || !to) return { ok: false, error: "名字不能为空" };
    const doc = readSession(input.sessionId);
    if (!doc) return { ok: false, error: "找不到这场会" };
    const names = readNames(input.sessionId, doc);
    for (const [key, value] of Object.entries(names)) if (value === from) names[key] = to;
    names[from] = to;
    writeNames(input.sessionId, names);
    const people = readPeople();
    if (!people.includes(to)) people.push(to);
    writePeople(people);
    return { ok: true };
  }

  function rememberPerson(name: string): void {
    const people = readPeople();
    if (!people.includes(name)) writePeople([...people, name]);
  }

  return {
    rootDir, invalidateDetail: forgetDetails, sessionDir, readPrefs, setAutoDiarize, setAutoTitle,
    beginAutoTitle, applyAutoTitle, skipAutoTitle, setSharedMicrophone, readPeople, readSession, writeSession,
    listSummaries, getDetail, readBookmarkState,
    correctTurn: (raw: unknown) => correctTranscriptTurn(raw, "correct"),
    undoTurnCorrection: (raw: unknown) => correctTranscriptTurn(raw, "undo"),
    resetTurnCorrection: (raw: unknown) => correctTranscriptTurn(raw, "reset"),
    searchTranscripts,
    addBookmark: (raw: unknown) => bookmarkAction(raw, "add"),
    deleteBookmark: (raw: unknown) => bookmarkAction(raw, "delete"),
    readNames: (id: string) => readNames(id),
    writeNames, rememberPerson, createRecording, saveDictation, renameSession, finalize, patchJobs,
    nextArtifact, recoverOrphans, discardEmptyRecording, renameSpeaker,
    invalidate: (id: string) => { forgetListed(); forgetDetails(id); },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
