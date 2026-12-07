import type { ActionResult, PermissionState } from "../../shared/types";

export type ProbePermissions = { microphone: PermissionState; screen: PermissionState };

export function mapMediaStatus(status: string): PermissionState {
  if (status === "granted" || status === "authorized") return "granted";
  if (status === "denied" || status === "restricted") return "denied";
  return "undetermined";
}

export const screenNeedsAllow = (state: PermissionState): boolean => state !== "granted";

export function startBlockers(input: { busy: boolean; hasApiKey: boolean; permissions: ProbePermissions }): ActionResult | null {
  if (input.busy) return { ok: false, error: "正在录音", code: "busy" };
  if (!input.hasApiKey) return { ok: false, error: "没有密钥不能开始", code: "no_key" };
  if (input.permissions.microphone !== "granted") return { ok: false, error: "需要麦克风权限", code: "no_mic" };
  if (input.permissions.screen !== "granted") return { ok: false, error: "需要屏幕录制权限", code: "no_screen" };
  return null;
}

export const micRequestResult = (granted: boolean): ActionResult =>
  granted ? { ok: true } : { ok: false, error: "需要麦克风权限", code: "no_mic" };
