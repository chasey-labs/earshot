import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TranscriptTurn } from "../../shared/types";
import { audioKey, toSessionTurns, transcribeFile, type FileAsrTurn } from "../providers/file-asr.ts";
import type { SessionStore } from "../store/sessions.ts";
import { mergeTurns, readRefinedFile, sessionTranscript } from "../store/transcript.ts";
import { hasWavBody, wavDurationMs } from "../store/wav.ts";
import type { EmbedFn } from "../voiceprint/embed-run.ts";
import { clustersFromTurns, identifySession } from "../voiceprint/pipeline.ts";

export type TranscribeFn = typeof transcribeFile;
export type IdentifyFn = typeof identifySession;

export function classifyJobFailure(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (msg === "提交结果未知") return "提交结果未知；再次重试可能重新计费";
  if (msg === "云端任务未完成，请手动重试") return msg;
  if (msg === "任务记录损坏") return "本机任务记录损坏，无法安全续跑";
  if (msg === "云端任务已过期" || msg === "云端结果已过期") return "云端记录已过期，重试将重新处理录音";
  if (/^转写服务请求失败：HTTP (429|5\d\d)$/.test(msg)) return "转写服务暂时不可用，请稍后重试";
  if (/401|403|invalid.?api.?key|unauthorized|密钥/i.test(msg)) return "密钥不对";
  if (/timeout|ETIMEDOUT|timed out|超时/i.test(msg)) return "转写超时";
  if (/ECONN|ENOTFOUND|network|fetch failed|socket|网络/i.test(msg)) return "网络不通";
  // Persist and display only fixed categories; never expose raw provider messages.
  return "处理没完成";
}

export async function processSession(opts: {
  apiKey: string; store: SessionStore; sessionId: string; mode: "all" | "refined" | "speakers";
  transcribe?: TranscribeFn; identify?: IdentifyFn; embed?: EmbedFn;
  onChange?: () => void; onRefinedReady?: (sessionId: string, signal?: AbortSignal) => void;
  onFail?: (job: "refined" | "speakers", reason: string) => void;
  signal?: AbortSignal; retryUncertainSubmission?: boolean;
}): Promise<void> {
  const transcribe = opts.transcribe ?? transcribeFile;
  const identify = opts.identify ?? identifySession;
  const doc = opts.store.readSession(opts.sessionId);
  if (!doc) throw new Error("找不到这场会");
  const dir = opts.store.sessionDir(opts.sessionId);
  const autoDiarize = doc.autoDiarize ?? opts.store.readPrefs().autoDiarize;
  const wantSpeakers = opts.mode === "speakers" || autoDiarize;
  const sharedMicrophone = doc.sharedMicrophone === true;
  const prevRefined = doc.jobs.refined;
  const checkCanceled = () => opts.signal?.throwIfAborted();
  let systemSucceeded = false;
  let published = false;

  opts.store.patchJobs(opts.sessionId, {
    refined: opts.mode === "speakers" ? undefined : { status: "running", reason: null },
    speakers: wantSpeakers ? { status: "running", reason: null } : undefined,
  });
  opts.onChange?.();

  try {
    checkCanceled();
    const micPath = join(dir, "mic.wav");
    const systemPath = join(dir, "system.wav");
    const canMic = hasWavBody(micPath);
    const canSystem = hasWavBody(systemPath);
    if (!canMic && !canSystem) throw new Error("没有可转写的音轨");

    const sourceKeys: { you?: string; other?: string } = {};
    const refinedPath = doc.jobs.refined.current ? join(dir, doc.jobs.refined.current) : null;
    const reusedTurns = !sharedMicrophone && opts.mode === "speakers" && refinedPath && existsSync(refinedPath)
      ? readRefinedFile(refinedPath) : null;
    const fallback = reusedTurns ?? sessionTranscript(dir, doc.jobs.refined.current, {});

    async function runTrack(
      track: "you" | "other", filePath: string, diarize: boolean, checkpointFile: string,
    ): Promise<{ rows: FileAsrTurn[]; error?: unknown }> {
      try {
        const key = await audioKey(filePath, diarize, opts.signal);
        sourceKeys[track] = key;
        const rows = await transcribe({
          apiKey: opts.apiKey, filePath, diarize, signal: opts.signal,
          checkpointPath: join(dir, checkpointFile), inputKey: key, retryUncertainSubmission: opts.retryUncertainSubmission,
        });
        return { rows };
      } catch (error) {
        return { rows: [], error };
      }
    }

    const micDiarize = sharedMicrophone && wantSpeakers;
    const emptyTrack = Promise.resolve<{ rows: FileAsrTurn[]; error?: unknown }>({ rows: [] });
    // Transcribe mic and system tracks concurrently to cut dual-track turnaround ~2x.
    const [micRes, systemRes] = await Promise.all([
      reusedTurns ? Promise.resolve(null)
        : canMic ? runTrack("you", micPath, micDiarize, micDiarize ? "asr-mic-speakers.json" : "asr-mic.json")
          : emptyTrack,
      canSystem ? runTrack("other", systemPath, wantSpeakers, wantSpeakers ? "asr-system-speakers.json" : "asr-system.json")
        : emptyTrack,
    ]);
    checkCanceled();

    const micError = micRes?.error;
    const systemError = systemRes.error;
    systemSucceeded = !canSystem || !systemError;
    const micTurns: TranscriptTurn[] = reusedTurns
      ? reusedTurns.filter(row => row.track === "you")
      : micError ? fallback.filter(row => row.track === "you")
        : canMic ? toSessionTurns(micRes!.rows, "you", micDiarize, sharedMicrophone) : [];
    const systemTurns = systemError ? fallback.filter(row => row.track === "other") : toSessionTurns(systemRes.rows, "other", wantSpeakers);

    const missingSpeakers = wantSpeakers && ((!systemError && systemTurns.some(row => row.speaker === "对方"))
      || (sharedMicrophone && !micError && micTurns.some(row => row.speaker === "现场")));
    if (sharedMicrophone && micError) systemSucceeded = false;
    const turns = mergeTurns(micTurns, systemTurns);
    if ((micError || systemError) && !turns.length) throw micError ?? systemError;
    if (opts.mode === "speakers" && systemError && (reusedTurns || !canMic || micError)) throw systemError;

    const refinedName = opts.store.nextArtifact(opts.sessionId, "refined");
    const previousNames = opts.store.readNames(opts.sessionId);
    let previousKeys: typeof sourceKeys | undefined;
    try { previousKeys = refinedPath ? JSON.parse(readFileSync(refinedPath, "utf8")).sourceKeys : undefined; } catch { /* legacy or absent draft */ }
    const sameSource = previousKeys && previousKeys.other === sourceKeys.other && (!sharedMicrophone || previousKeys.you === sourceKeys.you);
    const sameSystem = sameSource && JSON.stringify(fallback.filter(r => r.speaker !== "你")) === JSON.stringify(turns.filter(r => r.speaker !== "你"));
    writeFileSync(join(dir, `${refinedName}.previous-names.json`), JSON.stringify({ artifact: doc.jobs.refined.current, names: previousNames }), { mode: 0o600 });
    opts.store.writeNames(opts.sessionId, previousNames);
    writeFileSync(join(dir, refinedName), `${JSON.stringify({ turns, sourceKeys }, null, 2)}\n`, { mode: 0o600 });

    let speakersName: string | undefined;
    if (wantSpeakers && systemSucceeded && !missingSpeakers) {
      speakersName = opts.store.nextArtifact(opts.sessionId, "speakers");
      const speakers = [...new Set(turns.filter(r => r.speaker !== "你").map(r => r.speaker))];
      let durationMs = 0;
      try { durationMs = wavDurationMs(systemPath); } catch { durationMs = 0; }
      const clusters = clustersFromTurns(systemTurns, durationMs);
      if (sharedMicrophone && canMic) clusters.push(...clustersFromTurns(micTurns, wavDurationMs(micPath), "you"));
      writeFileSync(join(dir, speakersName), `${JSON.stringify({ speakers, clusters }, null, 2)}\n`);
    }

    opts.store.patchJobs(opts.sessionId, {
      refined: { status: "done", current: refinedName, reason: null },
      speakers: missingSpeakers ? { status: "failed", current: null, reason: "文字已保存，服务未返回完整说话人分组" }
        : wantSpeakers ? (systemSucceeded ? { status: "done", current: speakersName ?? null, reason: null } : { status: "failed", current: null, reason: null }) : undefined,
    });
    opts.store.writeNames(opts.sessionId, sameSystem ? previousNames : {});
    if (!sameSystem) writeFileSync(join(dir, "auto-names.json"), "{}\n", { mode: 0o600 });
    if (missingSpeakers) opts.onFail?.("speakers", "文字已保存，服务未返回完整说话人分组");
    published = true;
    if (micError || systemError) throw micError ?? systemError;
  } catch (err) {
    const cancelled = Boolean(opts.signal?.aborted);
    const reason = cancelled ? "已取消" : classifyJobFailure(err);
    const nextState = { status: cancelled ? "canceled" as const : "failed" as const, reason: cancelled ? null : reason };
    if (!cancelled) {
      console.error("[earshot] post job failed", opts.sessionId, reason);
      if (opts.mode === "speakers") opts.onFail?.("speakers", reason);
      else {
        opts.onFail?.("refined", reason);
        if (wantSpeakers && !(systemSucceeded && published)) opts.onFail?.("speakers", reason);
      }
    }
    opts.store.patchJobs(opts.sessionId, opts.mode === "speakers"
      ? { refined: published ? nextState : { ...prevRefined }, speakers: nextState }
      : { refined: nextState, speakers: wantSpeakers && !(systemSucceeded && published) ? nextState : undefined });
  }

  const after = opts.store.readSession(opts.sessionId);
  if (!opts.signal?.aborted && after?.jobs.refined.status === "done") {
    try { opts.onRefinedReady?.(opts.sessionId, opts.signal); } catch { /* optional naming */ }
  }
  if (!opts.signal?.aborted && after?.jobs.speakers.status === "done") {
    try { await identify({ store: opts.store, sessionId: opts.sessionId, embed: opts.embed, signal: opts.signal }); } catch { /* voiceprint optional */ }
  }
  opts.onChange?.();
}
