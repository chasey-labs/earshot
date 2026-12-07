import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { AUDIO_IMPORT_LIMITS, tryDecodePcmWav, type AudioDecoder } from "./import-audio.ts";

const DECODER_INIT = `window.__earshotImport = {
  chunks: [],
  push(b64) { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); this.chunks.push(u); return true; },
  chunk(start, size) {
    const audio = this.decoded, pcm = new ArrayBuffer(size * 2), view = new DataView(pcm);
    const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
    for (let i = 0; i < size; i++) {
      let s = 0; for (const ch of channels) s += ch[start + i] / channels.length;
      s = Math.max(-1, Math.min(1, Number.isFinite(s) ? s : 0));
      view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
    }
    return new Uint8Array(pcm);
  }
}; true;`;

const DECODER_DECODE = `(async () => {
  const state = window.__earshotImport, blob = new Blob(state.chunks); state.chunks = [];
  const url = URL.createObjectURL(blob), media = new Audio(); media.preload = 'metadata';
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('无法读取音频时长')), 15000);
      media.onloadedmetadata = () => { clearTimeout(t); resolve(); };
      media.onerror = () => { clearTimeout(t); reject(new Error('该音频编码暂不支持，请转换为 WAV、MP3 或 M4A 后重试')); };
      media.src = url;
    });
    if (!Number.isFinite(media.duration) || media.duration <= 0) throw new Error('无法读取音频时长');
    if (media.duration > 1800) throw new Error('音频最长 30 分钟；请先分段再导入');
    const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > 1800 || decoded.numberOfChannels > 8 || decoded.length * decoded.numberOfChannels * 4 > 256 * 1024 * 1024)
      throw new Error('音频解码后过大；请转换为单声道或分段后重试');
    if (decoded.sampleRate !== 16000 || decoded.length <= 0) throw new Error('无法将音频转换为 16 kHz');
    state.decoded = decoded;
    return { durationSec: decoded.length / 16000, samples: decoded.length, channels: decoded.numberOfChannels };
  } finally { media.pause(); media.removeAttribute('src'); media.load(); URL.revokeObjectURL(url); }
})()`;

/** Decodes 16-bit PCM WAV directly in Node; falls back to an isolated sandboxed Chromium renderer for MP3/M4A/other codecs. */
export const decodeWithChromium: AudioDecoder = async (path, options) => {
  const check = () => { if (options.signal.aborted) throw new Error("已取消导入"); };
  check();
  const info = await stat(path);
  if (!info.isFile() || info.size <= 0 || info.size > AUDIO_IMPORT_LIMITS.bytes) throw new Error("单个音频最多 64 MB");
  const fast = await tryDecodePcmWav(path, options);
  if (fast) return fast;

  const isolated = session.fromPartition(`earshot-import-${randomUUID()}`);
  isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith("data:text/html,") }));
  isolated.on("will-download", event => event.preventDefault());
  const window = new BrowserWindow({
    width: 1, height: 1, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  let rejectEnded: (reason: Error) => void = () => {};
  const ended = new Promise<never>((_resolve, reject) => { rejectEnded = reject; });
  const abort = () => { rejectEnded(new Error("已取消导入")); if (!window.isDestroyed()) window.destroy(); };
  options.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => { rejectEnded(new Error("音频转换超时；请分段后重试")); if (!window.isDestroyed()) window.destroy(); }, 180_000);
  window.webContents.once("render-process-gone", () => rejectEnded(new Error("音频转换进程已停止；请转换为较小的音频后重试")));
  window.once("closed", () => rejectEnded(new Error("音频转换已停止")));

  async function run() {
    check();
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src blob:; connect-src 'none'; script-src 'none'"><title>Earshot audio import</title>`;
    await window.loadURL(`data:text/html,${encodeURIComponent(html)}`);
    await window.webContents.executeJavaScript(DECODER_INIT);
    let copied = 0;
    for await (const chunk of createReadStream(path, { highWaterMark: AUDIO_IMPORT_LIMITS.chunkBytes })) {
      check(); copied += chunk.length;
      if (copied > info.size || copied > AUDIO_IMPORT_LIMITS.bytes) throw new Error("音频文件在转换时发生变化");
      await window.webContents.executeJavaScript(`window.__earshotImport.push('${(chunk as Buffer).toString("base64")}')`);
      options.onProgress?.((copied / info.size) * 20);
    }
    if (copied !== info.size) throw new Error("音频文件在转换时发生变化");
    check();
    const result = await window.webContents.executeJavaScript(DECODER_DECODE) as { durationSec: number; samples: number; channels: number };
    if (!Number.isInteger(result.samples) || result.samples <= 0 || result.samples > AUDIO_IMPORT_LIMITS.durationSec * AUDIO_IMPORT_LIMITS.sampleRate
      || result.durationSec !== result.samples / AUDIO_IMPORT_LIMITS.sampleRate) throw new Error("音频转换结果无效");
    const step = AUDIO_IMPORT_LIMITS.chunkBytes / 2;
    for (let offset = 0; offset < result.samples; offset += step) {
      check();
      const length = Math.min(step, result.samples - offset);
      const chunk = await window.webContents.executeJavaScript(`window.__earshotImport.chunk(${offset}, ${length})`);
      check();
      if (!(chunk instanceof Uint8Array) || chunk.byteLength !== length * 2) throw new Error("音频转换数据不完整");
      options.onPCM(chunk);
      options.onProgress?.(20 + ((offset + length) / result.samples) * 80);
    }
    return { durationSec: result.durationSec };
  }
  try { return await Promise.race([run(), ended]); }
  finally {
    clearTimeout(timer); options.signal.removeEventListener("abort", abort);
    if (!window.isDestroyed()) window.destroy();
    isolated.webRequest.onBeforeRequest(null);
    await isolated.clearStorageData();
  }
};
