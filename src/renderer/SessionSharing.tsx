import { useEffect, useId, useRef, useState } from "react";
import type { CopyTranscriptInput, ExportFormat } from "../shared/types";
import { handleMenuKeys, useAction, usePresence } from "./ui";

export function SessionSharing({ sessionId, available, why, exporting, onExport }: {
  sessionId: string;
  available: boolean;
  why: string;
  exporting: ExportFormat | null;
  onExport: (format: ExportFormat) => void;
}) {
  const [copied, setCopied] = useState<"agent" | "text" | null>(null);
  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  const { busy, error, run } = useAction(sessionId);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuEl = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const menuId = useId();
  const errorId = useId();
  const disabled = !available || busy || exporting !== null;

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function closeMenu(restoreFocus = false) {
    if (restoreFocus) trigger.current?.focus();
    setOpen(false);
  }
  function openMenu(last = false) {
    setOpen(true);
    queueMicrotask(() => {
      const items = menuEl.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
      items?.[last ? items.length - 1 : 0]?.focus();
    });
  }
  async function copy(kind: CopyTranscriptInput["kind"]) {
    if (disabled) return;
    clearTimeout(timer.current);
    setCopied(null);
    const ok = await run(() => window.earshot.copyTranscript({ sessionId, kind }), "复制没完成，请重试");
    if (ok) {
      setCopied(kind);
      timer.current = setTimeout(() => setCopied(null), 2200);
    }
  }

  return (
    <div
      className="session-sharing"
      ref={root}
      onKeyDown={event => {
        if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(true); }
      }}
      onBlur={event => {
        if (open && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="btn ghost copy-agent"
        disabled={disabled}
        title={available ? "复制本地转录路径，供本机 Agent 读取；内容会自动更新" : why}
        aria-describedby={error ? errorId : undefined}
        aria-label={busy ? "复制中" : "复制给 Agent"}
        onClick={() => void copy("agent")}
      >
        <span className="t-icon-swap" data-state={copied ? "b" : "a"} aria-hidden="true">
          <span className="t-icon" data-icon="a"><svg viewBox="0 0 20 20"><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M12 4V3H3v9h1" /></svg></span>
          <span className="t-icon" data-icon="b"><svg viewBox="0 0 20 20"><path d="m4 10 4 4 8-8" /></svg></span>
        </span>
        <span>{copied ? (copied === "text" ? "全文已复制" : "已复制") : busy ? "复制中…" : "复制给 Agent"}</span>
      </button>
      <span className="sr-only" role="status">
        {copied ? (copied === "text" ? "全文已复制" : "已复制，粘贴给本机 Agent 即可") : ""}
      </span>
      <button
        ref={trigger}
        type="button"
        className="btn ghost more-actions"
        aria-label="更多操作"
        title="更多操作"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => open ? closeMenu(true) : openMenu()}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openMenu(event.key === "ArrowUp");
          }
        }}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1" /><circle cx="10" cy="10" r="1" /><circle cx="16" cy="10" r="1" /></svg>
      </button>
      {presence.present && (
        <div
          ref={menuEl}
          id={menuId}
          role="menu"
          aria-label="会话操作"
          aria-hidden={!open}
          inert={!open}
          data-origin="top-right"
          className={`share-menu t-dropdown ${presence.className}`}
          onKeyDown={event => handleMenuKeys(event, event.currentTarget)}
        >
          <button type="button" role="menuitem" disabled={disabled} onClick={() => { closeMenu(true); void copy("text"); }}>
            复制全文
          </button>
          <div className="share-menu-divider" role="separator" />
          {(["txt", "json"] as const).map(format => (
            <button key={format} type="button" role="menuitem" disabled={disabled} title={why} onClick={() => { closeMenu(true); onExport(format); }}>
              {exporting === format ? "导出中…" : `导出 ${format.toUpperCase()}…`}
            </button>
          ))}
        </div>
      )}
      {error ? <p id={errorId} className="share-error" role="alert">{error}</p> : null}
    </div>
  );
}
