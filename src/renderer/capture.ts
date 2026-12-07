import { encodeCaptureFrames, FRAME_SAMPLES, PCM_RATE, resampleFloat } from "../shared/pcm";
import type { Track } from "../shared/types";

const leftover: Record<Track, Float32Array> = { you: new Float32Array(0), other: new Float32Array(0) };

const PROCESSOR = `class CaptureProcessor extends AudioWorkletProcessor {
  constructor(o) { super(); this.frameSamples = o.processorOptions?.frameSamples || 2048; this.pending = new Float32Array(0); }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    const next = new Float32Array(this.pending.length + ch.length);
    next.set(this.pending); next.set(ch, this.pending.length);
    let off = 0;
    while (off + this.frameSamples <= next.length) {
      const frame = next.slice(off, off + this.frameSamples);
      this.port.postMessage(frame, [frame.buffer]);
      off += this.frameSamples;
    }
    this.pending = next.slice(off);
    return true;
  }
}
registerProcessor("capture-processor", CaptureProcessor);`;

async function openContext(): Promise<AudioContext> {
  try {
    const ctx = new AudioContext({ sampleRate: PCM_RATE });
    if (ctx.sampleRate === PCM_RATE) { await ctx.resume(); return ctx; }
    await ctx.close();
  } catch { /* fallback to default rate and resample */ }
  const fallback = new AudioContext();
  await fallback.resume();
  return fallback;
}

function attachTrack(context: AudioContext, track: Track, stream: MediaStream): void {
  const node = new AudioWorkletNode(context, "capture-processor", {
    numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit",
    processorOptions: { frameSamples: Math.max(1, Math.round((context.sampleRate * FRAME_SAMPLES) / PCM_RATE)) },
  });
  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    if (!event.data?.length) return;
    const at16k = context.sampleRate === PCM_RATE ? event.data : resampleFloat(event.data, context.sampleRate, PCM_RATE);
    const { frames, rest } = encodeCaptureFrames(track, leftover[track], at16k);
    leftover[track] = rest.length ? Float32Array.from(rest) : new Float32Array(0);
    for (const frame of frames) window.capture.sendPcm(frame.track, frame.pcm);
  };
  const mute = context.createGain();
  mute.gain.value = 0;
  context.createMediaStreamSource(stream).connect(node);
  node.connect(mute);
  mute.connect(context.destination);
}

void (async () => {
  try {
    const { sourceId } = await window.capture.begin();
    const context = await openContext();
    await context.audioWorklet.addModule(URL.createObjectURL(new Blob([PROCESSOR], { type: "text/javascript" })));
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch { throw new Error("需要麦克风权限"); }
    let loopback: MediaStream;
    try {
      loopback = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId } },
        video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId, maxWidth: 2, maxHeight: 2 } },
      } as unknown as MediaStreamConstraints);
      for (const track of loopback.getVideoTracks()) track.stop();
    } catch (err) {
      for (const track of mic.getTracks()) track.stop();
      throw new Error(err instanceof Error && err.message ? err.message : "需要屏幕录制权限");
    }
    attachTrack(context, "you", mic);
    attachTrack(context, "other", loopback);
    window.capture.ready();
  } catch (err) {
    window.capture.failed(err instanceof Error ? err.message : "采集没起来");
  }
})();
