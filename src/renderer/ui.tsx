import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import type { ActionResult, RecordingLive, SessionSummary } from "../shared/types";

/* ── Shared hooks & keyboard navigation ────────────────────────── */

export function useAction(scope?: string) {
  const pending = useRef(false);
  const active = useRef(true);
  const current = useRef(scope);
  current.current = scope;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { setError(null); }, [scope]);

  async function run(action: () => Promise<ActionResult | void>, fallback = "操作未完成，请重试"): Promise<boolean> {
    if (pending.current) return false;
    const reqScope = scope;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (!active.current || current.current !== reqScope) return false;
      if (result && !result.ok) { setError(result.error); return false; }
      return true;
    } catch {
      if (active.current && current.current === reqScope) setError(fallback);
      return false;
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

export function usePresence(open: boolean, closeToken = "--dropdown-close-dur") {
  const [retained, setRetained] = useState(open);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (open) {
      setRetained(true);
      const frame = requestAnimationFrame(() => setEntered(true));
      return () => cancelAnimationFrame(frame);
    }
    setEntered(false);
    const style = getComputedStyle(document.documentElement).getPropertyValue(closeToken).trim();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? 0 : (parseFloat(style) || 0) * (style.endsWith("ms") ? 1 : 1000);
    const timer = setTimeout(() => setRetained(false), duration);
    return () => clearTimeout(timer);
  }, [open, closeToken]);
  return { present: open || retained, className: open ? (entered ? "is-open" : "") : "is-closing" };
}

export function useElapsed(live: RecordingLive | null): number {
  const [now, setNow] = useState(() => Date.now());
  const mark = useMemo(() => ({ sec: live?.elapsedSec ?? 0, at: Date.now() }), [live?.elapsedSec, live?.sessionId, live?.phase]);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  if (!live) return 0;
  if (live.phase && live.phase !== "recording") return live.elapsedSec;
  return mark.sec + Math.max(0, Math.floor((now - mark.at) / 1000));
}

export function handleMenuKeys(event: KeyboardEvent, container: HTMLElement | null, selector = "button:not(:disabled)"): void {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(container?.querySelectorAll<HTMLButtonElement>(selector) ?? []);
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0
    : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

/* ── Shared UI primitives ──────────────────────────────────────── */

export function ActionButton({ action, failure, children, disabled, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  action: () => Promise<ActionResult | void>;
  failure: string;
}) {
  const { busy, error, run } = useAction();
  return (
    <span className="action-control">
      <button {...props} type="button" disabled={disabled || busy} aria-busy={busy} onClick={() => void run(action, failure)}>
        {children}
      </button>
      {error && <span className="field-err" role="alert">{error}</span>}
    </span>
  );
}

export function ActivitySignal() {
  return (
    <span className="activity-signal" aria-hidden="true">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg>
    </span>
  );
}

export function SettingSwitch({ label, description, enabled, save, className, descriptionId, children }: {
  label: string;
  description: ReactNode;
  enabled: boolean;
  save: (on: boolean) => Promise<ActionResult | void>;
  className?: string;
  descriptionId?: string;
  children?: ReactNode;
}) {
  const autoId = useId();
  const descId = descriptionId ?? autoId;
  const { busy, error, run } = useAction();
  return (
    <div className={className ? `set-row ${className}` : "set-row"}>
      <div>
        {label}
        <p className="why" id={descId}>{description}</p>
        {children}
        {error && <p className="field-err" role="alert">{error}</p>}
      </div>
      <button
        type="button"
        className={`knob${enabled ? " on" : ""}`}
        role="switch"
        aria-label={label}
        aria-describedby={descId}
        aria-checked={enabled}
        aria-busy={busy}
        disabled={busy}
        onClick={() => void run(() => save(!enabled), "设置未保存，请重试")}
      />
    </div>
  );
}

export function NameEditor({
  label, value, original, maxLength, busy, error, hint, children,
  allowUnchanged = false, saveLabel = "保存", onChange, onSave, onCancel,
}: {
  label: string;
  value: string;
  original: string;
  maxLength: number;
  busy: boolean;
  error?: string | null;
  hint?: string;
  children?: ReactNode;
  allowUnchanged?: boolean;
  saveLabel?: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const canSave = Boolean(value.trim()) && (allowUnchanged || value.trim() !== original.trim());
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  return (
    <form
      className="name-editor"
      aria-label={`修改${label}`}
      aria-busy={busy}
      onSubmit={event => { event.preventDefault(); if (!busy && !composing.current && canSave) onSave(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) {
          if (event.key === "Enter") event.preventDefault();
          return;
        }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (!busy && canSave) onSave();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) onCancel();
        }
      }}
    >
      <label htmlFor={id}>{label}</label>
      {hint && <p className="name-editor-hint" id={`${id}-hint`}>{hint}</p>}
      <input
        id={id}
        ref={input}
        value={value}
        maxLength={maxLength}
        readOnly={busy}
        autoComplete="off"
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        aria-invalid={Boolean(error)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onChange={event => onChange(event.target.value)}
      />
      {children}
      {error && <p className="name-editor-error" id={`${id}-error`} role="alert">{error}</p>}
      <div className="name-editor-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" className="btn primary" disabled={busy || !canSave}>{busy ? "保存中…" : saveLabel}</button>
      </div>
    </form>
  );
}

export function AnimatedSessionTitle({ value }: { value: Pick<SessionSummary, "id" | "title" | "titleSource" | "titleRevision"> }) {
  const previous = useRef(value);
  const [leaving, setLeaving] = useState<string | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = value;
    const changed = before.id === value.id && before.title !== value.title
      && value.titleSource === "auto" && value.titleRevision !== before.titleRevision;
    if (!changed || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setLeaving(null);
      return;
    }
    setLeaving(before.title);
    const timer = window.setTimeout(() => setLeaving(null), 260);
    return () => window.clearTimeout(timer);
  }, [value.id, value.title, value.titleSource, value.titleRevision]);
  return (
    <span className={`animated-session-title${leaving !== null ? " is-renaming" : ""}`}>
      {leaving !== null && <span className="title-leaving" aria-hidden="true">{leaving}</span>}
      <span className="title-current">{value.title}</span>
    </span>
  );
}

/* ── Icons ─────────────────────────────────────────────────────── */

export const MicIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M6.5 11a5.5 5.5 0 0 0 11 0M12 16.5V21" />
  </svg>
);

export const ScreenIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
    <path d="M4 9v6h4l5 4V5L8 9H4zM16.2 8.2a5 5 0 0 1 0 7.6M18.5 5.8a8.5 8.5 0 0 1 0 12.4" />
  </svg>
);

export const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden>
    <path d="M4 2.6v8.8l8-4.4-8-4.4z" />
  </svg>
);

export const PauseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden>
    <path d="M3 2h3v10H3zM8 2h3v10H8z" />
  </svg>
);

export const CloseIcon = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <path d="M2 2l6 6M8 2L2 8" />
  </svg>
);

export const SearchIcon = () => (
  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <circle cx="8.5" cy="8.5" r="5.5" />
    <path d="m13 13 4 4" />
  </svg>
);

export const EditIcon = () => (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m12 4 4 4M4 12l9-9 4 4-9 9-5 1 1-5Z" />
  </svg>
);
