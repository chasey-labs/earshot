import { useId, useRef, useState } from "react";
import type { ActionResult, CorrectTurnInput, TranscriptTurn, TurnCorrectionInput } from "../shared/types";
import { formatClock } from "./helpers";
import { useAction } from "./ui";

export function TranscriptEditor({ sessionId, turn, onSave, onUndo, onReset, onClose }: {
  sessionId: string;
  turn: TranscriptTurn;
  onSave: (input: CorrectTurnInput) => Promise<ActionResult>;
  onUndo: (input: TurnCorrectionInput) => Promise<ActionResult>;
  onReset: (input: TurnCorrectionInput) => Promise<ActionResult>;
  onClose: () => void;
}) {
  const prefix = useId();
  const [draft, setDraft] = useState({ sessionId, turnId: turn.id, text: turn.text, speaker: turn.speaker, revision: turn.correction?.revision });
  const composing = useRef(false);
  const { busy, error, setError, run } = useAction(`${sessionId}:${turn.id}`);
  const changed = draft.text !== turn.text || draft.speaker.trim() !== turn.speaker.trim();
  const stale = draft.sessionId !== sessionId || draft.turnId !== turn.id || draft.revision !== turn.correction?.revision;
  const unavailable = !turn.correction;
  const clock = formatClock(turn.tStartMs / 1000);

  async function submit(action: "save" | "undo" | "reset") {
    if (stale || !draft.revision || (action === "save" && (!changed || !draft.text.trim() || !draft.speaker.trim()))) return;
    const input = { sessionId, turnId: turn.id, revision: draft.revision };
    const ok = await run(() => (
      action === "save" ? onSave({ ...input, text: draft.text, speaker: draft.speaker.trim() })
        : action === "undo" ? onUndo(input) : onReset(input)
    ), "修改没能保存，请重试");
    if (ok) onClose();
  }

  return (
    <form
      className="transcript-editor"
      aria-label={`修改 ${clock} 这一段`}
      aria-busy={busy}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) {
          if (event.key === "Enter") event.preventDefault();
          return;
        }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); void submit("save"); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
      }}
      onSubmit={event => { event.preventDefault(); if (!composing.current) void submit("save"); }}
    >
      <div className="tool-heading">
        <strong>修改这一段 · {clock}</strong>
        <button type="button" className="tool-text-button" disabled={busy} onClick={onClose}>取消</button>
      </div>
      <p className="tool-hint">只修改这一段。说话人姓名不会登记为声纹。</p>
      <label htmlFor={`${prefix}-speaker`}>这一段的说话人</label>
      <input id={`${prefix}-speaker`} autoFocus value={draft.speaker} maxLength={80} disabled={busy || unavailable} onChange={e => setDraft({ ...draft, speaker: e.target.value })} />
      <label htmlFor={`${prefix}-text`}>正文</label>
      <textarea id={`${prefix}-text`} rows={4} value={draft.text} maxLength={20_000} disabled={busy || unavailable} onChange={e => setDraft({ ...draft, text: e.target.value })} />
      {stale && (
        <p className="tool-error" role="alert">
          这段转写已更新。
          <button
            type="button"
            className="tool-text-button"
            disabled={busy}
            onClick={() => { setDraft({ sessionId, turnId: turn.id, text: turn.text, speaker: turn.speaker, revision: turn.correction?.revision }); setError(null); }}
          >
            载入最新内容
          </button>
        </p>
      )}
      {unavailable && <p className="tool-error" role="alert">这段暂时无法编辑，请查看转写提示。</p>}
      {error && <p className="tool-error" role="alert">{error}</p>}
      {turn.correction?.edited && (
        <details className="transcript-original">
          <summary>查看原始转写</summary>
          <p>{turn.correction.originalSpeaker}：{turn.correction.originalText}</p>
        </details>
      )}
      <div className="tool-actions">
        <button type="button" disabled={busy || stale || !turn.correction?.canUndo} onClick={() => void submit("undo")}>撤销上次修改</button>
        <button type="button" disabled={busy || stale || !turn.correction?.edited} onClick={() => void submit("reset")}>恢复原稿</button>
        <button type="submit" className="tool-primary" disabled={busy || stale || unavailable || !changed || !draft.text.trim() || !draft.speaker.trim()}>
          {busy ? "保存中…" : "保存修改"}
        </button>
      </div>
    </form>
  );
}
