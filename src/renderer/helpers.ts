import type { ActionResult, AppSnapshot, RecordingLive, SessionDetail, SessionJobs, TranscriptTurn } from "../shared/types";

/* ── Date & duration formatting ────────────────────────────────── */

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatStartTime(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function isSameDay(iso: string, day: Date): boolean {
  const d = new Date(iso);
  return d.getFullYear() === day.getFullYear() && d.getMonth() === day.getMonth() && d.getDate() === day.getDate();
}

export function formatListWhen(iso: string, now = new Date()): string {
  if (isSameDay(iso, now)) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(iso, yesterday)) return "昨天";
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatDuration(sec: number, minuteUnit: string): string {
  if (sec < 60) return `${Math.max(0, Math.floor(sec))} 秒`;
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  if (h > 0) {
    const rem = m % 60;
    return rem ? `${h} 小时 ${rem} ${minuteUnit}` : `${h} 小时`;
  }
  return `${m} ${minuteUnit}`;
}

export const formatDurationShort = (sec: number): string => formatDuration(sec, "分");
export const formatDurationLong = (sec: number): string => formatDuration(sec, "分钟");

export function formatClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

export function formatTurnClock(tStartMs: number, startedAt: string | null): string {
  if (startedAt) {
    const t = new Date(new Date(startedAt).getTime() + tStartMs);
    return `${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
  }
  return formatClock(tStartMs / 1000);
}

/* ── Popover & scroll positioning ──────────────────────────────── */

export type PopoverPoint = { left: number; top: number };

export function anchorPopover(
  anchor: { left: number; top: number; right: number; bottom: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 8,
  pad = 8,
): PopoverPoint {
  let left = anchor.left;
  let top = anchor.bottom + gap;
  if (left + size.width > viewport.width - pad) left = Math.max(pad, viewport.width - size.width - pad);
  if (left < pad) left = pad;
  if (top + size.height > viewport.height - pad) top = anchor.top - size.height - gap;
  if (top < pad) top = pad;
  return { left, top };
}

export function shouldStickToBottom(scrollTop: number, scrollHeight: number, clientHeight: number, threshold = 48): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

export function scrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}

export type ScrollRow = { id: string; timeMs: number; top: number; height: number };
export type ScrollAnchor = {
  id: string | null;
  timeMs: number;
  offset: number;
  top: number;
  following: boolean;
  confirmedCount: number;
};

export function captureScrollAnchor(
  rows: ScrollRow[], top: number, height: number, viewport: number, confirmedCount: number,
): ScrollAnchor {
  const row = rows.find(r => r.top + r.height > top) ?? rows.at(-1);
  return {
    id: row?.id ?? null,
    timeMs: row?.timeMs ?? 0,
    offset: row ? top - row.top : 0,
    top,
    following: shouldStickToBottom(top, height, viewport),
    confirmedCount,
  };
}

export function restoreScrollTop(anchor: ScrollAnchor, rows: ScrollRow[], height: number, viewport: number): number {
  const max = Math.max(0, height - viewport);
  if (anchor.following) return max;
  const row = rows.find(r => r.id === anchor.id)
    ?? [...rows].reverse().find(r => r.timeMs <= anchor.timeMs)
    ?? rows[0];
  return Math.max(0, Math.min(max, row ? row.top + Math.min(anchor.offset, row.height - 1) : anchor.top));
}

/* ── Session list selection, removal & job/voice status ────────── */

export type SessionSelection = { ids: string[]; anchor: string | null };

export function selectSessionRows(
  current: SessionSelection,
  visible: string[],
  id: string,
  modifiers: { metaKey?: boolean; shiftKey?: boolean } = {},
): SessionSelection {
  if (!visible.includes(id)) return current;
  const kept = current.ids.filter(value => visible.includes(value));
  if (modifiers.shiftKey) {
    const anchor = current.anchor && visible.includes(current.anchor) ? current.anchor : id;
    const from = visible.indexOf(anchor);
    const to = visible.indexOf(id);
    const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { ids: modifiers.metaKey ? visible.filter(v => kept.includes(v) || range.includes(v)) : range, anchor };
  }
  if (modifiers.metaKey) {
    const ids = kept.includes(id)
      ? kept.filter(v => v !== id)
      : visible.filter(v => kept.includes(v) || v === id);
    return { ids, anchor: id };
  }
  return { ids: [id], anchor: id };
}

export function createSessionRemover(send: (id: string) => Promise<ActionResult>) {
  const pending = new Map<string, Promise<ActionResult>>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(fn => fn());
  return {
    isPending: (id: string) => pending.has(id),
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    remove(id: string): Promise<ActionResult> {
      const existing = pending.get(id);
      if (existing) return existing;
      const req = Promise.resolve().then(() => send(id)).finally(() => { pending.delete(id); emit(); });
      pending.set(id, req);
      emit();
      return req;
    },
  };
}

export const sessionRemoval = createSessionRemover(id => window.earshot.deleteSession(id));

export function sessionSideHint(jobs: SessionJobs): string | null {
  if (jobs.refined === "failed" || jobs.speakers === "failed") return "处理未完成";
  if (jobs.refined === "canceling" || jobs.speakers === "canceling") return "取消中";
  if (jobs.refined === "canceled" || jobs.speakers === "canceled") return "已取消";
  return null;
}

export function workBarMessage(jobs: SessionJobs): string {
  if (jobs.waiting) return "等待前面的录音处理完成";
  const refined = jobs.refined === "running";
  const speakers = jobs.speakers === "running";
  if (refined && speakers) return "正在转写录音并区分说话人";
  if (refined) return "正在转写录音";
  if (speakers) return "正在区分说话人";
  return "正在处理";
}

export type WorkFeedback = { kind: "failed" | "canceling" | "canceled"; text: string; retry?: "refined" | "speakers" };

const failureText = (stage: string, reason?: string) =>
  `${stage}未完成${reason && reason !== "处理没完成" ? `：${reason}` : ""}`;

export function workFeedback(jobs: SessionJobs): WorkFeedback[] {
  if (jobs.refined === "canceling" || jobs.speakers === "canceling") return [{ kind: "canceling", text: "正在取消…" }];
  const notices: WorkFeedback[] = [];
  if (jobs.refined === "canceled") notices.push({ kind: "canceled", text: "处理已取消", retry: "refined" });
  else if (jobs.speakers === "canceled") notices.push({ kind: "canceled", text: "说话人区分已取消", retry: "speakers" });
  const both = jobs.refined === "failed" && jobs.speakers === "failed" && jobs.failedReason === jobs.speakersFailReason;
  if (jobs.refined === "failed") notices.push({ kind: "failed", text: failureText(both ? "录音处理" : "录音转写", jobs.failedReason), retry: "refined" });
  if (jobs.speakers === "failed" && !both) notices.push({ kind: "failed", text: failureText("区分说话人", jobs.speakersFailReason), retry: "speakers" });
  return notices;
}

const VOICE_MESSAGES: [string, string][] = [
  ["running", "名字已保存，正在记住声音…"],
  ["pending", "名字已保存，撤销期结束后记住声音。"],
  ["unavailable", "名字已保存，声音暂未记住。可重试。"],
  ["conflicting", "名字已保存，片段中可能有不同声音，暂不用于跨会识别。"],
  ["insufficient", "名字已保存，清晰的声音片段不足。"],
  ["stale", "本场分组已更新，声音尚未记住。"],
];

export function voiceRegistrationMessage(records: SessionDetail["voiceRegistrations"], name: string): string | undefined {
  const states = records?.filter(row => row.name === name).map(row => row.status) ?? [];
  if (!states.length) return;
  return VOICE_MESSAGES.find(([key]) => states.includes(key as never))?.[1] ?? "已记住声音，下次录音会尝试自动识别。";
}

/* ── Snapshot equality & structural sharing ────────────────────── */

export function glanceRecordingEqual(a: RecordingLive | null, b: RecordingLive | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.connection !== b.connection || a.phase !== b.phase || a.storageWarning !== b.storageWarning) return false;
  if (a.sessionId !== b.sessionId || a.elapsedSec !== b.elapsedSec || a.glanceVisible !== b.glanceVisible) return false;
  if (a.turns.length !== b.turns.length) return false;
  const partials = (turns: TranscriptTurn[]) => turns.filter(t => t.partial).map(t => `${t.id}::${t.text}`).join("||");
  if (partials(a.turns) !== partials(b.turns)) return false;
  const lastA = a.turns[a.turns.length - 1];
  const lastB = b.turns[b.turns.length - 1];
  if (!lastA && !lastB) return true;
  if (!lastA || !lastB) return false;
  return lastA.id === lastB.id && lastA.text === lastB.text
    && Boolean(lastA.partial) === Boolean(lastB.partial) && lastA.track === lastB.track;
}

function shareTurns(previous: TranscriptTurn[] | undefined, next: TranscriptTurn[]): TranscriptTurn[] {
  if (!previous) return next;
  const byId = new Map(previous.map(row => [row.id, row]));
  const shared = next.map(row => {
    const old = byId.get(row.id);
    return old && old.track === row.track && old.speaker === row.speaker && old.text === row.text
      && old.tStartMs === row.tStartMs && old.tEndMs === row.tEndMs && old.partial === row.partial ? old : row;
  });
  return shared.length === previous.length && shared.every((row, i) => row === previous[i]) ? previous : shared;
}

export function shareSnapshotTurns(previous: AppSnapshot | null, next: AppSnapshot): AppSnapshot {
  const recording = next.recording ? {
    ...next.recording,
    turns: shareTurns(previous?.recording?.sessionId === next.recording.sessionId ? previous.recording.turns : undefined, next.recording.turns),
  } : null;
  const selected = next.selected ? {
    ...next.selected,
    turns: next.selected.id === recording?.sessionId
      ? recording.turns
      : shareTurns(previous?.selected?.id === next.selected.id ? previous.selected.turns : undefined, next.selected.turns),
  } : null;
  return { ...next, recording, selected };
}
