import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { UsageEvent, UsagePeriod, UsageSummary } from "../../shared/types.ts";
import { writeJson } from "../store/json.ts";

export const HTTP_BASE = "https://dashscope.aliyuncs.com";
export const PRICING_DATE = "2026-09-08";
export const PRICING_SOURCE = "https://help.aliyun.com/zh/model-studio/model-pricing";
export const BILLING_SOURCE = "https://help.aliyun.com/zh/model-studio/bill-query-and-cost-management";
export const BALANCE_SOURCE = "https://help.aliyun.com/zh/user-center/bill-view";

const RETENTION_DAYS = 366;
const MAX_EVENTS = 10_000;
const ASR_PRICES: Record<string, number> = {
  "fun-asr": 0.00022,
  "fun-asr-realtime": 0.00033,
  "qwen-audio-3.0-asr-flash-streaming": 0.00033,
  "qwen3-asr-flash-realtime": 0.00033,
};
// [maxInputTokensInclusive, cnyPer1MInput, cnyPer1MOutput]
const LLM_TIERS: Record<string, [number, number, number][]> = {
  "qwen-flash": [[128_000, 0.15, 1.5], [256_000, 0.6, 6], [Infinity, 1.2, 12]],
  "qwen3.8-flash": [[Infinity, 1, 3]],
  "qwen3.7-flash": [[32_768, 0.2, 0.8], [262_144, 0.6, 2.4], [Infinity, 1.2, 4.8]],
  "qwen3.7-plus": [[262_144, 2, 8], [Infinity, 6, 24]],
};
const MODELS = new Set([...Object.keys(ASR_PRICES), ...Object.keys(LLM_TIERS), "qwen-audio-3.1-asr-flash-streaming"]);
const KINDS = new Set(["file-asr", "realtime-asr", "dictation-asr", "polish", "session-title"]);

const positive = (value: unknown, cap: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= cap ? value : undefined;

/** Only documented response fields; never infer token counts from text length. */
export function parseUsage(raw: unknown): { audioSeconds?: number; inputTokens?: number; outputTokens?: number } {
  if (!raw || typeof raw !== "object") return {};
  const root = raw as Record<string, any>;
  const usage = root.usage ?? root.payload?.usage ?? root.payload?.output?.usage;
  if (!usage || typeof usage !== "object") return {};
  const audioSeconds = positive(usage.duration, 172_800);
  const inputTokens = positive(usage.prompt_tokens ?? usage.input_tokens, 10_000_000);
  const outputTokens = positive(usage.completion_tokens ?? usage.output_tokens, 10_000_000);
  return {
    ...(audioSeconds !== undefined ? { audioSeconds } : {}),
    ...(Number.isInteger(inputTokens) ? { inputTokens } : {}),
    ...(Number.isInteger(outputTokens) ? { outputTokens } : {}),
  };
}

export function estimateCny(event: UsageEvent): number | null {
  const audioRate = ASR_PRICES[event.model];
  if (audioRate !== undefined) return event.audioSeconds === undefined ? null : event.audioSeconds * audioRate;
  const tiers = LLM_TIERS[event.model];
  if (!tiers || event.inputTokens === undefined || event.outputTokens === undefined) return null;
  const [, inRate, outRate] = tiers.find(([limit]) => event.inputTokens! <= limit)!;
  return (event.inputTokens * inRate + event.outputTokens * outRate) / 1_000_000;
}

function validEvent(raw: unknown): raw is UsageEvent {
  if (!raw || typeof raw !== "object") return false;
  const row = raw as UsageEvent;
  return typeof row.id === "string" && /^[a-f0-9]{64}$/.test(row.id) && Number.isSafeInteger(row.at) && row.at > 0
    && MODELS.has(row.model) && KINDS.has(row.kind)
    && (row.measurement === "provider" || row.measurement === "local")
    && (!row.outcome || row.outcome === "succeeded" || row.outcome === "uncertain")
    && (row.audioSeconds === undefined || positive(row.audioSeconds, 172_800) !== undefined)
    && (row.inputTokens === undefined || (Number.isInteger(row.inputTokens) && positive(row.inputTokens, 10_000_000) !== undefined))
    && (row.outputTokens === undefined || (Number.isInteger(row.outputTokens) && positive(row.outputTokens, 10_000_000) !== undefined));
}

export function createUsageLedger(path: string, now: () => number = Date.now) {
  let trackingSince = now();
  let events: UsageEvent[] = [];
  let capped = false;
  let error: string | undefined;
  if (existsSync(path)) {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      if (raw.version !== 1 || !Number.isSafeInteger(raw.trackingSince) || !Array.isArray(raw.events) || raw.events.length > MAX_EVENTS
        || !raw.events.every(validEvent) || new Set(raw.events.map((e: UsageEvent) => e.id)).size !== raw.events.length) throw new Error();
      trackingSince = raw.trackingSince; events = raw.events; capped = raw.capped === true;
    } catch { error = "本机用量记录无法读取，统计不完整；原文件已保留。"; }
  }
  const unreadable = Boolean(error);

  function record(input: UsageEvent): void {
    if (unreadable) return;
    const event: UsageEvent = {
      id: createHash("sha256").update(`${input.kind}:${input.id}`).digest("hex"),
      at: input.at, model: input.model, kind: input.kind, measurement: input.measurement,
      ...(input.audioSeconds !== undefined ? { audioSeconds: input.audioSeconds } : {}),
      ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}),
      ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}),
      outcome: input.outcome ?? "succeeded",
    };
    if (!validEvent(event) || event.at > now() + 60_000) { error = "部分用量数据无效，未纳入统计。"; return; }
    const cutoff = now() - RETENTION_DAYS * 86_400_000;
    if (event.at < cutoff) return;
    const prev = events.find(row => row.id === event.id);
    if (prev) {
      event.at = prev.at;
      if (prev.measurement === "provider" && event.measurement === "local") {
        event.audioSeconds = prev.audioSeconds; event.measurement = "provider";
        event.inputTokens = prev.inputTokens; event.outputTokens = prev.outputTokens;
      } else if (prev.measurement === event.measurement && prev.audioSeconds !== undefined && event.audioSeconds !== undefined) {
        event.audioSeconds = Math.max(prev.audioSeconds, event.audioSeconds);
      }
      if (prev.outcome === "succeeded") event.outcome = "succeeded";
    }
    let next = events.filter(row => row.id !== event.id && row.at >= cutoff);
    next.push(event);
    next.sort((a, b) => a.at - b.at);
    if (next.length > MAX_EVENTS) { capped = true; next = next.slice(-MAX_EVENTS); }
    try {
      const firstAt = Math.min(trackingSince, event.at);
      writeJson(path, { version: 1, trackingSince: firstAt, capped, events: next });
      events = next; trackingSince = firstAt; error = undefined;
    } catch { error = "本机用量记录未能保存，统计可能遗漏；转写结果不受影响。"; }
  }

  function summary(period: UsagePeriod = "month"): UsageSummary {
    if (!["today", "month", "all"].includes(period)) throw new Error("用量时间范围无效");
    const current = now();
    const date = new Date(current);
    const since = period === "today" ? new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
      : period === "month" ? new Date(date.getFullYear(), date.getMonth(), 1).getTime()
        : Math.max(trackingSince, current - RETENTION_DAYS * 86_400_000);
    const byModel = new Map<string, UsageSummary["rows"][number]>();
    const records: UsageSummary["records"] = [];
    let audioSeconds = 0, inputTokens = 0, outputTokens = 0, estimatedCny = 0, unpricedRequests = 0, localMeasuredRequests = 0, unconfirmedRequests = 0;
    for (const event of events) {
      if (event.at < since || event.at > current) continue;
      let row = byModel.get(event.model);
      if (!row) {
        row = { model: event.model, requests: 0, audioSeconds: 0, inputTokens: 0, outputTokens: 0, estimatedCny: 0, unpricedRequests: 0 };
        byModel.set(event.model, row);
      }
      const estimate = estimateCny(event);
      const a = event.audioSeconds ?? 0, inp = event.inputTokens ?? 0, out = event.outputTokens ?? 0;
      row.requests += 1; row.audioSeconds += a; row.inputTokens += inp; row.outputTokens += out;
      audioSeconds += a; inputTokens += inp; outputTokens += out;
      if (estimate === null) { row.unpricedRequests += 1; unpricedRequests += 1; }
      else { row.estimatedCny += estimate; estimatedCny += estimate; }
      if (event.measurement === "local") localMeasuredRequests += 1;
      if (event.outcome === "uncertain") unconfirmedRequests += 1;
      records.push({ ...event, outcome: event.outcome ?? "succeeded", estimatedCny: estimate });
    }
    records.reverse();
    return {
      period, since, updatedAt: current, trackingSince, requests: records.length,
      audioSeconds, inputTokens, outputTokens, estimatedCny, unpricedRequests, localMeasuredRequests, unconfirmedRequests,
      records, rows: [...byModel.values()],
      actualBilling: "unavailable", balanceCny: null,
      billingReason: "当前 DashScope API Key 仅用于模型调用。账单和账户余额查询需要阿里云财务 OpenAPI 的独立身份与权限，无法用此 Key 读取。",
      pricingDate: PRICING_DATE, retentionDays: RETENTION_DAYS, capped,
      ...(error ? { error } : {}),
    };
  }
  return { record, summary };
}

let current: ReturnType<typeof createUsageLedger> | undefined;
export function configureUsage(path: string): void { current = createUsageLedger(path); }
export function recordUsage(event: UsageEvent): void { try { current?.record(event); } catch { /* metering must never discard a transcript */ } }
export function getUsageSummary(period: UsagePeriod = "month"): UsageSummary {
  if (!current) throw new Error("用量统计尚未就绪");
  return current.summary(period);
}
