import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ActionResult, AppSnapshot, SessionSummary } from "../shared/types";
import { formatDurationShort, formatListWhen, formatStartTime, sessionRemoval, sessionSideHint } from "./helpers";
import { AnimatedSessionTitle, handleMenuKeys, NameEditor, useAction, usePresence } from "./ui";

export function SessionTitle({ sessionId, title, titleSource, titleRevision, disabled = false }: Pick<SessionSummary, "title" | "titleSource" | "titleRevision"> & {
  sessionId: string;
  disabled?: boolean;
}) {
  return (
    <SessionRow
      key={sessionId}
      titleOnly
      selected={false}
      onSelect={() => {}}
      row={{
        id: sessionId, title, titleSource, titleRevision,
        startedAt: "", durationSec: 0, status: disabled ? "recording" : "complete",
        jobs: { live: "idle", refined: "idle", speakers: "idle" },
      }}
    />
  );
}

export function SessionRow({
  row, selected, active = selected, onSelect, titleOnly = false, onContextSelect,
  deleteTargets = [row.id], deletionBlocked = false, interactionDisabled = false, onDelete,
}: {
  row: SessionSummary;
  selected: boolean;
  active?: boolean;
  titleOnly?: boolean;
  onSelect: (id: string, modifiers?: { metaKey?: boolean; shiftKey?: boolean }) => void;
  onContextSelect?: () => void;
  deleteTargets?: string[];
  deletionBlocked?: boolean;
  interactionDisabled?: boolean;
  onDelete?: (ids: string[]) => Promise<ActionResult>;
}) {
  const [point, setPoint] = useState<{ left: number; top: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.title);
  const { busy, error, setError, run } = useAction(row.id);
  const removing = useSyncExternalStore(sessionRemoval.subscribe, () => sessionRemoval.isPending(row.id), () => false);
  const presence = usePresence(Boolean(point));
  const lastPoint = useRef(point);
  if (point) lastPoint.current = point;
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuTargets = useRef(deleteTargets);

  useEffect(() => { setEditing(false); }, [row.id]);
  const recording = row.status === "recording";
  const typeLabel = row.kind === "dictation" ? "语音输入" : "语音录制";
  const close = (focus = false) => { setPoint(null); if (focus) trigger.current?.focus(); };
  const cancelRename = () => { setEditing(false); setError(null); requestAnimationFrame(() => trigger.current?.focus()); };

  function rename() {
    if (recording || busy || removing || interactionDisabled) return;
    close();
    onSelect(row.id);
    setError(null);
    setDraft(row.title);
    setEditing(true);
  }
  function open(position?: { left: number; top: number }) {
    if (interactionDisabled || removing || !trigger.current) return;
    menuTargets.current = [...deleteTargets];
    onContextSelect?.();
    const rect = trigger.current.getBoundingClientRect();
    setPoint({
      left: Math.max(8, Math.min(position?.left ?? rect.left, innerWidth - 208)),
      top: Math.max(8, Math.min(position?.top ?? rect.bottom + 4, innerHeight - 56)),
    });
  }

  useEffect(() => {
    if (!point) return;
    (menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? menu.current)?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !(titleOnly && trigger.current?.contains(event.target as Node))) close();
    };
    const dismiss = () => close();
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [point, titleOnly]);

  async function act(action: "delete" | "rename") {
    if (action === "rename" && (!draft.trim() || draft.trim() === row.title.trim())) return;
    close(action !== "rename");
    const ok = await run(async () => {
      if (action === "delete") {
        const res = onDelete ? await onDelete(menuTargets.current) : await sessionRemoval.remove(row.id);
        return onDelete ? { ok: true as const } : res;
      }
      return window.earshot.renameSession({ sessionId: row.id, title: draft.trim() });
    });
    if (ok && action === "rename") cancelRename();
  }

  const hint = sessionSideHint(row.jobs);
  return (
    <div
      data-session-id={row.id}
      className={`${titleOnly ? "session-title" : "session-row"}${selected ? " selected" : ""}`}
      onContextMenu={event => { if (!editing) { event.preventDefault(); open({ left: event.clientX, top: event.clientY }); } }}
    >
      {editing ? (
        <div className="session-row-edit">
          <NameEditor
            label="会话名称"
            value={draft}
            original={row.title}
            maxLength={160}
            busy={busy}
            error={error}
            onChange={value => { setDraft(value); setError(null); }}
            onSave={() => void act("rename")}
            onCancel={cancelRename}
          />
        </div>
      ) : titleOnly ? (
        <h2 title={recording ? row.title : `${row.title}（双击改名）`} onDoubleClick={rename}>
          <AnimatedSessionTitle value={row} />
        </h2>
      ) : (
        <button
          ref={trigger}
          type="button"
          className={`sl-row${selected ? " on" : ""}`}
          aria-pressed={selected}
          aria-current={active ? "page" : undefined}
          aria-disabled={interactionDisabled || undefined}
          onClick={event => { if (!interactionDisabled) onSelect(row.id, event); }}
          onDoubleClick={event => { if (!event.metaKey && !event.shiftKey) rename(); }}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); open(); }
            if (event.key === "Enter" && !event.metaKey && !event.shiftKey) { event.preventDefault(); rename(); }
          }}
        >
          <span className="session-type" title={typeLabel} aria-label={typeLabel}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {row.kind === "dictation"
                ? <path d="M4 5h16M4 10h16M4 15h10M4 20h7" />
                : <><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3" /></>}
            </svg>
          </span>
          <span className="sl-title" title={row.title}><AnimatedSessionTitle value={row} /></span>
          <span className="sl-meta">
            {formatListWhen(row.startedAt)} {formatStartTime(row.startedAt)} · {formatDurationShort(row.durationSec)}{hint ? ` · ${hint}` : ""}
          </span>
        </button>
      )}
      {titleOnly && !editing && (
        <button
          ref={trigger}
          type="button"
          className="session-title-menu"
          aria-label={`操作会话：${row.title}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(point)}
          disabled={busy || removing}
          onClick={() => point ? close() : open()}
          onKeyDown={event => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); }
            if (event.key === "F2") { event.preventDefault(); rename(); }
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
        </button>
      )}
      {error && !editing && <p className="field-err" role="alert">{error}</p>}
      {presence.present && createPortal(
        <div
          ref={menu}
          tabIndex={-1}
          className={`session-menu t-dropdown ${presence.className}`}
          inert={!point}
          aria-hidden={!point}
          role="menu"
          aria-label="会话操作"
          style={lastPoint.current ?? undefined}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === "Escape" || event.key === "Tab") { if (event.key === "Escape") event.preventDefault(); close(true); return; }
            handleMenuKeys(event, menu.current);
          }}
        >
          <button
            type="button"
            role="menuitem"
            className="danger"
            disabled={recording || deletionBlocked || removing}
            title={recording ? "请先停止录制并保存" : deletionBlocked || removing ? "正在删除，请稍候" : undefined}
            onClick={() => void act("delete")}
          >
            {menuTargets.current.length > 1 ? `删除 ${menuTargets.current.length} 个会话` : "删除"}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

export function DeletionNotices({ values }: { values: NonNullable<AppSnapshot["deletions"]> }) {
  const { busy, error, setError, run } = useAction();
  const visible = Boolean(values.length || busy || error);
  const presence = usePresence(visible, "--toast-close");
  const lastMessage = useRef("");
  const failed = values.some(v => v.error);
  if (visible) {
    const core = failed ? "部分会话未能移到废纸篓，仍保留在本机。"
      : busy ? "正在恢复会话…"
        : !values.length ? "恢复未完成"
          : values.length === 1 ? `已删除「${values[0].title}」`
            : `已删除 ${values.length} 场会话`;
    lastMessage.current = `${core}${error ? ` · ${error}` : ""}`;
  }
  if (!presence.present) return null;
  return (
    <div className={`name-undo deletion-notice t-toast ${presence.className}`} inert={!visible} aria-hidden={!visible}>
      <p role="status">{lastMessage.current}</p>
      {values.length > 0 && (
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => void run(async () => {
            const results = await Promise.all(
              values.map(v => window.earshot.undoDeleteSession(v.sessionId).catch(() => ({ ok: false as const, error: "恢复未完成，请重试" }))),
            );
            const failCount = results.filter(r => !r.ok).length;
            return failCount ? { ok: false as const, error: `${failCount === 1 ? "会话" : `${failCount} 场会话`}未恢复，请检查废纸篓或重试。` } : { ok: true as const };
          })}
        >
          {busy ? "恢复中…" : failed ? "恢复会话" : "撤销"}
        </button>
      )}
      {error && <button type="button" className="btn text" onClick={() => setError(null)}>关闭提示</button>}
    </div>
  );
}
