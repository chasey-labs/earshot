import type { RecordingLive } from "../shared/types";
import { formatClock } from "./helpers";
import { useAction, useElapsed } from "./ui";

const REASONS: Record<string, string> = {
  transport: "网络连接中断", "ready-timeout": "连接超时", "provider-timeout": "转写服务超时",
  server: "转写服务暂时不可用", "rate-limit": "转写服务请求过于频繁", auth: "密钥无效或没有访问权限",
  quota: "账户余额或额度不足", "invalid-request": "转写设置不受支持", provider: "转写服务拒绝请求",
  "task-finished": "转写任务意外结束",
};

export function StopRecording({ recording }: { recording: RecordingLive | null }) {
  const { busy, error, run } = useAction(recording?.sessionId);
  const stopping = busy || recording?.phase === "stopping";
  return (
    <>
      <button
        type="button"
        className="btn stop"
        disabled={!recording || stopping || recording.phase === "starting"}
        onClick={() => void run(window.earshot.stop, "未能停止录音，请重试")}
      >
        {stopping ? "停止中…" : recording?.phase === "finalize_failed" ? "重试保存" : "停止录制"}
      </button>
      {error ? <span className="recording-error" role="alert">{error}</span> : null}
    </>
  );
}

export function RecordingClock({ recording }: { recording: RecordingLive | null }) {
  const elapsed = useElapsed(recording);
  if (!recording) return <span className="recording-clock">未在录制</span>;
  const labels = { starting: "正在启动", stopping: "正在停止", finalize_failed: "保存未完成" } as Record<string, string>;
  const label = (recording.phase && labels[recording.phase]) || "录音中";
  return <span className="recording-clock"><i aria-hidden />{label} <time>{formatClock(elapsed)}</time></span>;
}

export function RealtimeNotice({ recording, compact = false }: { recording: RecordingLive; compact?: boolean }) {
  const connection = recording.connection ?? "connecting";
  const { busy, error, run } = useAction(`${recording.sessionId}:${connection}`);
  if (recording.phase === "finalize_failed") {
    return <div className="realtime-notice disconnected" role="status">录音已停止，保存尚未完成。请重试保存。</div>;
  }
  const disconnected = connection === "disconnected";
  const label = {
    connecting: "实时转写连接中",
    connected: "实时转写正常",
    disconnected: compact ? "转写已断开，录音继续" : "实时转写已断开，原始录音仍在保存",
    reconnecting: compact ? "转写重连中，录音继续" : "实时转写正在自动重连，原始录音仍在保存",
  }[connection];
  const explanation = connection === "connected" ? "" : Object.entries(recording.connectionDetail?.tracks ?? {}).map(([track, info]) => {
    const name = track === "you" ? "麦克风" : "系统声音";
    if (info.status === "connected") return `${name}：已连接`;
    if (info.status === "connecting") return `${name}：连接中`;
    const cause = (info.category && REASONS[info.category]) || "连接中断";
    if (info.status === "reconnecting") {
      const interval = info.retryDelayMs ? `，重试间隔 ${info.retryDelayMs / 1000} 秒` : "";
      return `${name}：${cause}，正在自动重试${interval}`;
    }
    return `${name}：${cause}${info.attempt >= 5 ? "，自动重连已达上限" : ""}`;
  }).join("；");
  return (
    <div className={`realtime-notice${disconnected ? " disconnected" : ""}${compact ? " compact" : ""}`}>
      <span role="status">{label}</span>
      {explanation ? <span role="status">{explanation}</span> : null}
      {recording.storageWarning ? <span role="status">{recording.storageWarning}</span> : null}
      {disconnected ? (
        <button
          type="button"
          className="btn text"
          disabled={busy || (recording.phase !== undefined && recording.phase !== "recording")}
          title="重连后继续识别后续音频；缺失段在停录后处理"
          onClick={() => void run(window.earshot.retryRealtime, "连接失败，请重试")}
        >
          重新连接
        </button>
      ) : null}
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
