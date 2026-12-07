import { BrowserWindow, desktopCapturer, ipcMain } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Track } from "../../shared/types";
import { createPcmWavWriter } from "../store/wav";
import { configureCapturePermissions, loadRendererPage } from "../windows/load";
import { noteScreenGranted } from "./screen";

function capturePreloadPath(): string {
  const dir = join(__dirname, "../preload");
  const cjs = join(dir, "capture.js"), mjs = join(dir, "capture.mjs");
  return !existsSync(cjs) && existsSync(mjs) ? mjs : cjs;
}

function waitForReady(win: BrowserWindow): { promise: Promise<void>; cancel: () => void } {
  let cancel = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const isSelf = (e: Electron.IpcMainEvent) => e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
    const finish = (done: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener("capture:ready", ok);
      ipcMain.removeListener("capture:failed", fail);
      done();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("采集没起来"))), 20_000);
    const ok = (e: Electron.IpcMainEvent) => { if (isSelf(e)) finish(resolve); };
    const fail = (e: Electron.IpcMainEvent, msg: unknown) => {
      if (isSelf(e)) finish(() => reject(new Error(typeof msg === "string" && msg ? msg : "采集没起来")));
    };
    cancel = () => finish(() => reject(new Error("采集没起来")));
    ipcMain.on("capture:ready", ok);
    ipcMain.on("capture:failed", fail);
  });
  return { promise, cancel };
}

export async function startCapture(opts: {
  destDir: string; onPcm: (track: Track, pcm: Buffer) => void; onCrash: () => void;
}): Promise<{ stop: () => Promise<void> }> {
  const [source] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } });
  if (!source) throw new Error("没有可录的屏幕");

  const writers = {
    you: createPcmWavWriter(join(opts.destDir, "mic.wav")),
    other: createPcmWavWriter(join(opts.destDir, "system.wav")),
  };
  const win = new BrowserWindow({
    show: false, width: 4, height: 4, skipTaskbar: true,
    webPreferences: { partition: "recording-capture", preload: capturePreloadPath(), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  configureCapturePermissions(win, "capture.html");

  let stopped = false;
  const fromSelf = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !stopped && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
  const onPcm = (event: Electron.IpcMainEvent, track: unknown, pcm: unknown): void => {
    if (!fromSelf(event) || !(pcm instanceof Uint8Array) || pcm.byteLength > 16384 || pcm.byteLength % 2) return;
    if (track !== "you" && track !== "other") return;
    const buf = Buffer.from(pcm);
    writers[track].write(buf);
    opts.onPcm(track, buf);
  };
  ipcMain.on("capture:pcm", onPcm);
  ipcMain.removeHandler("capture:begin");
  ipcMain.handle("capture:begin", event => {
    if (!fromSelf(event)) throw new Error("无效的采集请求");
    return { sourceId: source.id };
  });

  const teardown = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try {
      ipcMain.removeListener("capture:pcm", onPcm);
      ipcMain.removeHandler("capture:begin");
      if (!win.isDestroyed()) win.close();
    } finally { writers.you.close(); writers.other.close(); }
  };

  const ready = waitForReady(win);
  try {
    await loadRendererPage(win, "capture.html");
    await ready.promise;
    noteScreenGranted();
  } catch (err) {
    ready.cancel();
    await Promise.allSettled([ready.promise]);
    await teardown();
    throw err;
  }

  win.webContents.on("render-process-gone", () => { if (!stopped) opts.onCrash(); });
  return { stop: teardown };
}
