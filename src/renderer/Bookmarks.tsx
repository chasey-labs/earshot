import { useId, useState } from "react";
import type { ActionResult, AddBookmarkInput, Bookmark, DeleteBookmarkInput } from "../shared/types";
import { formatClock } from "./helpers";
import { useAction } from "./ui";

export function Bookmarks({ sessionId, items, positionMs, onAdd, onDelete, onSeek, showHeading = true }: {
  sessionId: string;
  showHeading?: boolean;
  items: Bookmark[];
  positionMs?: number;
  onAdd: (input: AddBookmarkInput) => Promise<ActionResult>;
  onDelete: (input: DeleteBookmarkInput) => Promise<ActionResult>;
  onSeek?: (positionMs: number) => void;
}) {
  const labelId = useId();
  const [label, setLabel] = useState("");
  const [feedback, setFeedback] = useState("");
  const { busy, error, run } = useAction(sessionId);

  async function act(bookmarkId?: string) {
    if (!bookmarkId && positionMs === undefined) return;
    setFeedback("");
    const ok = await run(
      () => bookmarkId ? onDelete({ sessionId, bookmarkId }) : onAdd({ sessionId, tStartMs: Math.round(positionMs!), label }),
      "标记没能保存，请重试",
    );
    if (ok) {
      if (!bookmarkId) setLabel("");
      setFeedback(bookmarkId ? "标记已删除" : "已添加标记");
    }
  }

  return (
    <section className="transcript-bookmarks" aria-label="录音标记">
      {showHeading && <div className="tool-heading"><strong>标记{items.length ? ` · ${items.length}` : ""}</strong><span className="tool-hint">方便稍后回听</span></div>}
      {positionMs !== undefined && (
        <form className="bookmark-add" onSubmit={event => { event.preventDefault(); void act(); }}>
          <label className="sr-only" htmlFor={labelId}>标记名称，可留空</label>
          <input id={labelId} placeholder="标记名称（可留空）" value={label} maxLength={80} disabled={busy} onChange={e => setLabel(e.target.value)} />
          <button type="submit" disabled={busy}>标记 {formatClock(positionMs / 1000)}</button>
        </form>
      )}
      {(error || feedback) && <p className="tool-hint" role="status">{error ?? feedback}</p>}
      {items.length > 0 ? (
        <ul>
          {items.map((bookmark, index) => {
            const name = bookmark.label || `标记 ${index + 1}`;
            const clock = formatClock(bookmark.tStartMs / 1000);
            return (
              <li key={bookmark.id}>
                <button type="button" className="bookmark-seek" disabled={!onSeek} onClick={() => onSeek?.(bookmark.tStartMs)} aria-label={`回听标记 ${bookmark.label || index + 1}，${clock}`}>
                  <time>{clock}</time><span>{name}</span>
                </button>
                <button type="button" className="tool-text-button" disabled={busy} aria-label={`删除标记 ${bookmark.label || index + 1}`} onClick={() => void act(bookmark.id)}>
                  删除
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="tool-hint">{positionMs === undefined ? "播放录音时可在当前位置添加标记。" : "听到重要内容时，添加一个标记。"}</p>
      )}
    </section>
  );
}
