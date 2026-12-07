import { useEffect, useState } from "react";
import type { ActionResult, PlaybackState } from "../shared/types";
import { formatClock } from "./helpers";
import { CloseIcon, PauseIcon, PlayIcon, useAction } from "./ui";

const SEEK_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];

export function PlaybackBar({ playback, blocked, onOpen }: {
  playback: PlaybackState;
  blocked: boolean;
  onOpen: (id: string) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const { busy, error, run } = useAction(playback.sessionId);
  useEffect(() => { setDraft(null); }, [playback.sessionId]);

  function exec(action: () => Promise<ActionResult>) {
    void run(action, "无法回听，请重试").finally(() => setDraft(null));
  }
  function seek() {
    if (draft !== null) exec(() => window.earshot.seekPlayback({ sessionId: playback.sessionId, positionSec: draft }));
  }
  function skip(seconds: number) {
    const positionSec = Math.max(0, Math.min(playback.durationSec, playback.positionSec + seconds));
    exec(() => window.earshot.seekPlayback({ sessionId: playback.sessionId, positionSec }));
  }

  const loading = playback.status === "loading";
  const playing = playback.status === "playing";
  const failed = playback.status === "error";
  const disabled = busy || loading || failed || blocked;
  const pos = draft ?? playback.positionSec;
  const label = loading ? "正在载入录音" : failed ? "回听未完成" : playing ? "正在回听" : playback.status === "ended" ? "播放结束" : "已暂停";
  const toggleLabel = loading ? "载入中" : failed ? "重试播放" : playing ? "暂停回听" : playback.status === "ended" ? "从头播放" : "继续播放";

  return (
    <section className="playback-bar" aria-label="回听控制" aria-busy={busy || loading}>
      <div className="playback-row">
        <button type="button" className="playback-title" title={`回到会话：${playback.title}`} onClick={() => onOpen(playback.sessionId)}>
          <strong>{playback.title}</strong>
          <span role="status">{label}</span>
        </button>
        <div className="playback-transport">
          <button type="button" className="playback-skip" aria-label="后退 5 秒" disabled={disabled} onClick={() => skip(-5)}>−5 秒</button>
          <button
            type="button"
            className="playback-toggle"
            disabled={busy || loading || blocked}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={() => exec(() => playing ? window.earshot.pausePlayback(playback.sessionId) : window.earshot.playSession(playback.sessionId))}
          >
            <span className="t-icon-swap" data-state={playing ? "b" : "a"} aria-hidden="true">
              <span className="t-icon" data-icon="a"><PlayIcon /></span>
              <span className="t-icon" data-icon="b"><PauseIcon /></span>
            </span>
          </button>
          <button type="button" className="playback-skip" aria-label="前进 5 秒" disabled={disabled} onClick={() => skip(5)}>+5 秒</button>
        </div>
        <div className="playback-tools">
          <select
            className="playback-rate"
            aria-label="播放速度"
            value={playback.rate}
            disabled={disabled}
            onChange={event => exec(() => window.earshot.setPlaybackRate(Number(event.target.value)))}
          >
            {[0.75, 1, 1.25, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
          <button type="button" className="icon-button" aria-label="结束回听" title="结束回听" disabled={busy} onClick={() => exec(window.earshot.stopPlayback)}>
            <CloseIcon />
          </button>
        </div>
      </div>
      <div className="playback-seek">
        <output>{formatClock(pos)}</output>
        <input
          type="range"
          aria-label="播放位置"
          aria-valuetext={`${formatClock(pos)}，共 ${formatClock(playback.durationSec)}`}
          min={0}
          max={playback.durationSec}
          step={0.1}
          value={pos}
          disabled={disabled}
          onChange={event => setDraft(Number(event.target.value))}
          onPointerUp={seek}
          onKeyUp={event => { if (SEEK_KEYS.includes(event.key)) seek(); }}
          onBlur={seek}
        />
        <span className="playback-duration">{formatClock(playback.durationSec)}</span>
      </div>
      {error || playback.error
        ? <p role="alert" className="playback-message error">{error ?? playback.error}</p>
        : playback.warning ? <p role="status" className="playback-message">{playback.warning}</p> : null}
    </section>
  );
}
