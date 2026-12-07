import { systemPreferences } from "electron";
import { createRequire } from "node:module";
import type { ActionResult, PermissionState } from "../../shared/types";
import { mapMediaStatus } from "./permissions.ts";

type MacPermissions = { getAuthStatus: (type: string) => string; askForScreenCaptureAccess: (openPreferences?: boolean) => void };
let capturedThisRun = false;
let warnedNoModule = false;

function macPermissions(): MacPermissions | null {
  try { return createRequire(import.meta.url)("node-mac-permissions") as MacPermissions; }
  catch (err) {
    if (!warnedNoModule) { warnedNoModule = true; console.error("[earshot] node-mac-permissions 加载失败，屏幕权限探测退回 Electron API", err); }
    return null;
  }
}

export function noteScreenGranted(): void { capturedThisRun = true; }

export function probeScreenPermission(): PermissionState {
  if (capturedThisRun) return "granted";
  const mac = macPermissions();
  const state = mapMediaStatus(mac ? mac.getAuthStatus("screen") : systemPreferences.getMediaAccessStatus("screen"));
  if (state === "granted") capturedThisRun = true;
  return state;
}

export async function requestScreenPermission(): Promise<ActionResult> {
  if (probeScreenPermission() === "granted") return { ok: true };
  const mac = macPermissions();
  const read = () => (mac ? mac.getAuthStatus("screen") : systemPreferences.getMediaAccessStatus("screen"));
  const before = read();
  mac?.askForScreenCaptureAccess();
  console.error(`[earshot] 屏幕权限申请：module=${mac ? "ok" : "missing"} before=${before} after=${read()}`);
  return probeScreenPermission() === "granted" ? { ok: true } : { ok: false, error: "需要屏幕录制权限", code: "no_screen" };
}
