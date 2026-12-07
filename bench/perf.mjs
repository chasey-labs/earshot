#!/usr/bin/env node
/**
 * Deterministic cross-checkout micro-benchmark for Earshot.
 * Runs identically on main@b416903 and robin/slim-fast:
 *   node bench/perf.mjs [--repo <checkout-dir>]
 *
 * Guarantees:
 * - Fixed PRNG seed, all fixtures generated in os.tmpdir() and removed on exit.
 * - Zero network calls, zero real API keys, never reads ~/Library/Application Support/Earshot/.
 * - All synthetic stub delays are explicitly reported alongside measured timings.
 */
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const repoArgIdx = process.argv.indexOf('--repo');
const repoRoot = resolve(repoArgIdx >= 0 && process.argv[repoArgIdx + 1] ? process.argv[repoArgIdx + 1] : process.cwd());

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadAny(candidates) {
  for (const rel of candidates) {
    const abs = join(repoRoot, rel);
    if (existsSync(abs)) return import(pathToFileURL(abs).href);
  }
  throw new Error(`Could not resolve module from: ${candidates.join(', ')}`);
}

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3));
};
const r2 = n => Number(n.toFixed(2));
const r3 = n => Number(n.toFixed(3));

async function runAppBench(root, sessionCount) {
  const { createSessionStore } = await loadAny(['src/main/store/sessions.ts']);
  const { assembleSnapshot } = await loadAny(['src/main/store/snapshot.ts']);
  const { createLiveBuffer } = await loadAny(['src/main/live.ts']);
  const rng = mulberry32(0xEA507 + sessionCount);
  const words = ['评审', '产品', '留存', '里程碑', '预算', '排期', '上线', '方案', '复盘', '接口', '性能优化', '声纹', '转写', '客户访谈'];
  const speakers = ['你', '小 A', '小 B', '小 C', '王明', '林晓'];

  const dir = join(root, `lib-${sessionCount}`);
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  writeFileSync(join(dir, 'prefs.json'), JSON.stringify({ autoDiarize: true, autoTitle: false, sharedMicrophone: false }));

  const ids = [];
  const baseTime = Date.parse('2026-09-01T09:00:00.000Z');
  for (let i = 0; i < sessionCount; i++) {
    const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    ids.push(id);
    const sdir = join(dir, 'sessions', id);
    mkdirSync(sdir, { recursive: true });
    const startedAt = new Date(baseTime + i * 3600_000).toISOString();
    const endedAt = new Date(baseTime + i * 3600_000 + 1800_000).toISOString();
    const title = `第 ${i + 1} 场${words[Math.floor(rng() * words.length)]}沟通`;
    writeFileSync(join(sdir, 'session.json'), JSON.stringify({
      schema_version: 1, id, title, titleSource: 'default', titleRevision: 0,
      startedAt, endedAt, durationSec: 1800, status: 'complete', autoDiarize: true,
      audio: { sampleRate: 16000, channels: 1, codec: 'pcm_s16le' },
      tracks: { microphone: true, system: true },
      jobs: { live: 'done', refined: { status: 'done', current: 'refined-v1.json' }, speakers: { status: 'done', current: 'speakers-v1.json' } },
    }));
    const turns = [];
    for (let j = 0; j < 120; j++) {
      const spk = speakers[Math.floor(rng() * speakers.length)];
      const w1 = words[Math.floor(rng() * words.length)];
      const w2 = words[Math.floor(rng() * words.length)];
      const extra = i === sessionCount - 3 && j === 95 ? ' 独一无二锚点词ALPHA' : '';
      turns.push({ id: `t-${j}`, track: spk === '你' ? 'you' : 'other', speaker: spk, tStartMs: j * 15000, text: `关于${w1}和${w2}的讨论结论第${j}句。${extra}` });
    }
    writeFileSync(join(sdir, 'refined-v1.json'), JSON.stringify({ turns }));
  }

  const t0 = performance.now();
  const store = createSessionStore(dir);
  const summaries = store.listSummaries();
  const storeInitMs = performance.now() - t0;

  const snapTimes = [];
  const runtime = {
    hasApiKey: true, permissions: { microphone: 'granted', screen: 'granted' },
    recording: null, playingSessionId: null, playback: null, capturePhase: 'idle',
    selectedId: ids[0], libraryRequest: 0,
  };
  for (let i = 0; i < 200; i++) {
    const s = performance.now();
    assembleSnapshot(store, runtime);
    snapTimes.push(performance.now() - s);
  }

  // Live recording hot-path: 500 incremental sentences + turns() reads
  const liveBuf = createLiveBuffer();
  const tLive = performance.now();
  for (let i = 0; i < 500; i++) {
    const track = i % 2 === 0 ? 'you' : 'other';
    liveBuf.apply(track, { sentenceId: String(Math.floor(i / 2)), text: `实时字幕第${i}帧内容`, tStartMs: i * 400, final: i % 2 === 1 });
    liveBuf.turns();
  }
  const liveOnSentence500Ms = performance.now() - tLive;

  if (typeof globalThis.gc === 'function') globalThis.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const tCold = performance.now();
  const coldRes = store.searchTranscripts({ query: '锚点词ALPHA', limit: 50 });
  const searchColdMs = performance.now() - tCold;
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const heapAfter = process.memoryUsage().heapUsed;

  const tWarm = performance.now();
  const warmRes = store.searchTranscripts({ query: '锚点词ALPHA', limit: 50 });
  const searchWarmMs = performance.now() - tWarm;

  return {
    sessions: summaries.length,
    turnsPerSession: 120,
    storeInitMs: r2(storeInitMs),
    snapshot200TotalMs: r2(snapTimes.reduce((a, b) => a + b, 0)),
    snapshotP50Ms: pct(snapTimes, 0.5),
    snapshotP95Ms: pct(snapTimes, 0.95),
    liveOnSentence500Ms: r2(liveOnSentence500Ms),
    searchColdMs: r2(searchColdMs),
    searchWarmMs: r2(searchWarmMs),
    searchHits: coldRes.ok ? coldRes.hits.length : -1,
    searchWarmHits: warmRes.ok ? warmRes.hits.length : -1,
    searchHeapDeltaKB: Math.round((heapAfter - heapBefore) / 1024),
  };
}

async function runAudioBench(root) {
  const { encodeCaptureFrames } = await loadAny(['src/shared/pcm.ts']);
  const { createPcmWavWriter } = await loadAny(['src/main/store/wav.ts']);
  const { openSessionAudio, AUDIO_CHUNK_BYTES } = await loadAny(['src/main/playback-audio.ts']);

  const rng = mulberry32(0xA0D10);
  const float60s = new Float32Array(16000 * 60);
  for (let i = 0; i < float60s.length; i++) float60s[i] = (rng() * 2 - 1) * 0.6;

  const tPcm = performance.now();
  let left = new Float32Array(0);
  for (let off = 0; off < float60s.length; off += 2048) {
    const out = encodeCaptureFrames('you', left, float60s.subarray(off, off + 2048));
    left = out.rest;
  }
  const pcmEncode60sMs = performance.now() - tPcm;

  const sdir = join(root, 'audio-60s');
  mkdirSync(sdir, { recursive: true });
  const pcmBuf = Buffer.alloc(16000 * 60 * 2);
  for (let i = 0; i < 16000 * 60; i++) pcmBuf.writeInt16LE(Math.round(float60s[i] * 32767), i * 2);
  for (const name of ['mic.wav', 'system.wav']) {
    const w = createPcmWavWriter(join(sdir, name));
    w.write(pcmBuf); w.close();
  }
  const dual = openSessionAudio(sdir);
  const tDual = performance.now();
  const dr = dual.openReader();
  for (let off = 0; off < dual.byteLength; off += AUDIO_CHUNK_BYTES) dr.read(off, Math.min(AUDIO_CHUNK_BYTES, dual.byteLength - off));
  dr.close();
  const playbackDualMix60sMs = performance.now() - tDual;

  const sdir1 = join(root, 'audio-60s-single');
  mkdirSync(sdir1, { recursive: true });
  const w1 = createPcmWavWriter(join(sdir1, 'system.wav')); w1.write(pcmBuf); w1.close();
  const single = openSessionAudio(sdir1);
  const tSingle = performance.now();
  const sr = single.openReader();
  for (let off = 0; off < single.byteLength; off += AUDIO_CHUNK_BYTES) sr.read(off, Math.min(AUDIO_CHUNK_BYTES, single.byteLength - off));
  sr.close();
  const playbackSingle60sMs = performance.now() - tSingle;

  return { pcmEncode60sMs: r2(pcmEncode60sMs), playbackDualMix60sMs: r2(playbackDualMix60sMs), playbackSingle60sMs: r2(playbackSingle60sMs) };
}

async function runImportWavBench(root) {
  const importMod = await loadAny(['src/main/import-audio.ts']);
  const { createPcmWavWriter } = await loadAny(['src/main/store/wav.ts']);
  const srcWav = join(root, 'import-5min.wav');
  const sessionsRoot = join(root, 'import-sessions');
  // 5 minutes 16kHz mono 16-bit PCM = 9.6 MB
  const pcm = Buffer.alloc(16000 * 300 * 2);
  for (let i = 0; i < 16000 * 300; i++) pcm.writeInt16LE((i * 131) & 0x3fff, i * 2);
  const w = createPcmWavWriter(srcWav); w.write(pcm); w.close();

  const hasNodeWavFastPath = typeof importMod.tryDecodePcmWav === 'function';
  let usedFastPath = false;
  // Fallback mirrors baseline import-audio-electron.ts's base64 chunk copy + DataView float->int16 encode (0ms synthetic Chromium launch delay).
  const baselineTransferFallback = async (filePath, opts) => {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(filePath);
    const data = raw.subarray(44);
    const chunkBytes = importMod.AUDIO_IMPORT_LIMITS.chunkBytes;
    const chunks = [];
    for (let off = 0; off < raw.length; off += chunkBytes) {
      const b64 = raw.subarray(off, off + chunkBytes).toString('base64');
      chunks.push(Uint8Array.from(Buffer.from(b64, 'base64')));
    }
    const samples = data.length / 2;
    const float = new Float32Array(samples);
    for (let i = 0; i < samples; i++) float[i] = data.readInt16LE(i * 2) / 32768;
    for (let off = 0; off < samples; off += chunkBytes / 2) {
      const len = Math.min(chunkBytes / 2, samples - off);
      const out = new ArrayBuffer(len * 2);
      const view = new DataView(out);
      for (let i = 0; i < len; i++) {
        const s = Math.max(-1, Math.min(1, float[off + i]));
        view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
      }
      opts.onPCM(new Uint8Array(out));
    }
    return { durationSec: samples / 16000 };
  };

  const t0 = performance.now();
  const res = await importMod.importAudio({
    sourcePath: srcWav,
    sessionsRoot,
    decode: async (filePath, opts) => {
      if (hasNodeWavFastPath) {
        const fast = await importMod.tryDecodePcmWav(filePath, opts);
        if (fast) { usedFastPath = true; return fast; }
      }
      return baselineTransferFallback(filePath, opts);
    },
    commit: () => {},
  });
  const importWav5MinMs = performance.now() - t0;

  return {
    durationSec: res.durationSec,
    importWav5MinMs: r2(importWav5MinMs),
    usedNodeWavFastPath: usedFastPath,
    note: usedFastPath
      ? 'Real Node streaming PCM WAV fast-path (0 Chromium windows launched).'
      : 'Baseline has no Node WAV fast-path; measured real file-copy + base64 chunk + DataView re-encode CPU/IO only (0ms synthetic Chromium boot delay added).',
  };
}

async function runTranscriptionBench(root) {
  const { createSessionStore } = await loadAny(['src/main/store/sessions.ts']);
  const { createPcmWavWriter } = await loadAny(['src/main/store/wav.ts']);
  const { processSession } = await loadAny(['src/main/jobs/post.ts']);
  const { transcribeFile } = await loadAny(['src/main/providers/file-asr.ts']);

  const stubDelaysMs = { policy: 50, upload: 100, submit: 50, cloudProcessingPerTrack: 600, download: 50 };
  const dir = join(root, 'post-dual');
  const store = createSessionStore(dir);
  const doc = store.createRecording();
  const pcm = Buffer.alloc(16000 * 10 * 2, 1);
  for (const name of ['mic.wav', 'system.wav']) {
    const w = createPcmWavWriter(join(store.sessionDir(doc.id), name));
    w.write(pcm); w.close();
  }
  store.finalize(doc.id, 'complete', { durationSec: 10 });

  const delay = ms => new Promise(r => setTimeout(r, ms));
  let taskSeq = 0;
  let pollRequests = 0;
  const readyAt = new Map();
  const stubFetch = async (url) => {
    if (url.includes('action=getPolicy')) {
      await delay(stubDelaysMs.policy);
      return new Response(JSON.stringify({ data: { upload_host: 'https://dashscope-file-bj.oss-cn-beijing.aliyuncs.com', upload_dir: 'tmp', oss_access_key_id: 'k', signature: 's', policy: 'p' } }), { status: 200 });
    }
    if (url.includes('dashscope-file-bj')) {
      await delay(stubDelaysMs.upload);
      return new Response('', { status: 200 });
    }
    if (url.includes('/services/audio/asr/transcription')) {
      await delay(stubDelaysMs.submit);
      const id = `task-${++taskSeq}`;
      readyAt.set(id, Date.now() + stubDelaysMs.cloudProcessingPerTrack);
      return new Response(JSON.stringify({ output: { task_id: id } }), { status: 200 });
    }
    if (url.includes('/api/v1/tasks/')) {
      pollRequests++;
      const id = url.split('/').pop();
      const done = Date.now() >= (readyAt.get(id) ?? 0);
      return new Response(JSON.stringify({
        output: done
          ? { task_status: 'SUCCEEDED', results: [{ transcription_url: `https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/${id}.json` }] }
          : { task_status: 'RUNNING' },
      }), { status: 200 });
    }
    if (url.includes('dashscope-result-bj')) {
      await delay(stubDelaysMs.download);
      return new Response(JSON.stringify({ transcripts: [{ sentences: [{ begin_time: 0, end_time: 3000, text: '测试转写结果', speaker_id: 0 }] }] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const t0 = performance.now();
  await processSession({
    apiKey: 'bench-not-a-key',
    store,
    sessionId: doc.id,
    mode: 'all',
    transcribe: opts => transcribeFile({ ...opts, fetchImpl: stubFetch }),
    identify: async () => ({}),
  });
  const postDualTrackMs = performance.now() - t0;
  return { postDualTrackMs: r2(postDualTrackMs), pollRequests, stubDelaysMs };
}

async function runRecognitionBench(root) {
  const selectMod = await loadAny(['src/main/voiceprint/pipeline.ts', 'src/main/voiceprint/select.ts']);
  const wavMod = await loadAny(['src/main/voiceprint/wav.ts', 'src/main/store/wav.ts']);
  const embedRunMod = await loadAny(['src/main/voiceprint/embed-run.ts']);
  const matchMod = await loadAny(['src/main/voiceprint/match.ts', 'src/main/voiceprint/book.ts']);
  const { createPcmWavWriter } = await loadAny(['src/main/store/wav.ts']);

  const stubDelaysMs = { forkAndModelLoadPerSpawn: 120, inferPerSegment: 10 };
  const wavPath = join(root, 'vp-120s.wav');
  const pcm = Buffer.alloc(16000 * 120 * 2);
  for (let i = 0; i < 16000 * 120; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 20) * 12000), i * 2);
  const w = createPcmWavWriter(wavPath); w.write(pcm); w.close();

  const clusters = [0, 1, 2, 3].map(idx => ({
    speaker: `小 ${String.fromCharCode(65 + idx)}`,
    segments: Array.from({ length: 6 }, (_, s) => ({ startMs: (idx * 30 + s * 5) * 1000, endMs: (idx * 30 + s * 5 + 4) * 1000 })),
  }));

  const tPrep = performance.now();
  const sampleVectors = [];
  for (const c of clusters) {
    const picked = selectMod.selectVoiceSamples(wavPath, c, clusters);
    for (const s of picked) sampleVectors.push(wavMod.s16leToFloat32(s.pcm));
  }
  const ref = new Float32Array(192).fill(1 / Math.sqrt(192));
  for (let i = 0; i < 200; i++) matchMod.cosine(ref, ref);
  const vpPrepCpuMs = performance.now() - tPrep;

  const dummyWorker = join(root, 'dummy-worker.js');
  writeFileSync(dummyWorker, '// stub');
  let forks = 0;
  let boxedArrayCount = 0;
  const fakeFork = () => {
    forks++;
    let modelLoaded = false;
    const listeners = new Map();
    const emit = (ev, ...args) => { for (const fn of listeners.get(ev) ?? []) fn(...args); };
    const child = {
      pid: 1000 + forks,
      on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); },
      off(ev, fn) { listeners.get(ev)?.delete(fn); },
      removeListener(ev, fn) { listeners.get(ev)?.delete(fn); },
      kill() { emit('exit', 0); },
      postMessage(msg) {
        if (Array.isArray(msg.samples)) boxedArrayCount++;
        const wait = (modelLoaded ? 0 : stubDelaysMs.forkAndModelLoadPerSpawn) + stubDelaysMs.inferPerSegment;
        modelLoaded = true;
        setTimeout(() => {
          const out = new Float32Array(192).fill(0.07216878);
          emit('message', msg.id !== undefined ? { id: msg.id, ok: true, embedding: out } : { ok: true, embedding: Array.from(out) });
        }, wait);
      },
    };
    return child;
  };

  const tEmbed = performance.now();
  const vecs = sampleVectors.slice(0, 12);
  while (vecs.length < 12) vecs.push(new Float32Array(16000 * 4));
  for (const v of vecs) {
    await embedRunMod.embedViaChild(v, '/fake/model.onnx', { fork: fakeFork, workerPath: dummyWorker });
  }
  if (typeof embedRunMod.disposeVoiceprintWorker === 'function') embedRunMod.disposeVoiceprintWorker();
  const vpEmbed12Ms = performance.now() - tEmbed;

  return {
    vpPrepCpuMs: r2(vpPrepCpuMs),
    vpEmbed12Ms: r2(vpEmbed12Ms),
    vpWorkerForks: forks,
    vpBoxedArrayMessages: boxedArrayCount,
    stubDelaysMs,
  };
}

const workRoot = mkdtempSync(join(tmpdir(), 'earshot-bench-'));
try {
  const report = {
    repo: repoRoot,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    app200: await runAppBench(workRoot, 200),
    app500: await runAppBench(workRoot, 500),
    audio: await runAudioBench(workRoot),
    importWav: await runImportWavBench(workRoot),
    transcription: await runTranscriptionBench(workRoot),
    recognition: await runRecognitionBench(workRoot),
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
