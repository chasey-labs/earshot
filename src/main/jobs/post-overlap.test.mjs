import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createSessionStore } from "../store/sessions.ts";
import { buildWavHeader } from "../store/wav.ts";
import { processSession } from "./post.ts";

test("both tracks start before system succeeds and microphone fails, preserving the system result on disk", async t => {
  const root = mkdtempSync(join(tmpdir(), "earshot-post-overlap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSessionStore(root);
  const doc = store.createRecording();
  store.finalize(doc.id, "complete");
  const pcm = Buffer.alloc(32_000);
  const wav = Buffer.concat([buildWavHeader(pcm.length), pcm]);
  const micName = "mic.wav", systemName = "system.wav";
  for (const file of [micName, systemName]) writeFileSync(join(store.sessionDir(doc.id), file), wav);

  const mic = Promise.withResolvers();
  const system = Promise.withResolvers();
  const bothStarted = Promise.withResolvers();
  const started = new Set();
  const systemRows = [{ tStartMs: 100, tEndMs: 500, text: "已保存的系统声音", speakerId: 0 }];
  const job = processSession({
    apiKey: "fixture-only", store, sessionId: doc.id, mode: "all",
    transcribe: ({ filePath }) => {
      const track = basename(filePath);
      started.add(track);
      if (started.has(micName) && started.has(systemName)) bothStarted.resolve();
      return track === micName ? mic.promise : system.promise;
    },
  });
  const waiting = new AbortController();
  // With serialized tracks, the first provider is blocked here and no I/O remains to start the second.
  const idle = once(process, "beforeExit", { signal: waiting.signal });
  try {
    await Promise.race([bothStarted.promise, job, idle]);
    assert.deepEqual(started, new Set([micName, systemName]), "both providers must start before either can settle");
    system.resolve(systemRows);
    await system.promise;
    mic.reject(new Error("network"));
  } finally {
    waiting.abort();
    mic.resolve([]);
    system.resolve(systemRows);
    await job;
  }

  const reopened = createSessionStore(root);
  const { refined, speakers } = reopened.readSession(doc.id).jobs;
  assert.equal(refined.status, "failed");
  assert.equal(refined.reason, "网络不通");
  assert.equal(speakers.status, "done");
  assert.deepEqual(reopened.getDetail(doc.id).turns.map(({ track, speaker, tStartMs, tEndMs, text }) => (
    { track, speaker, tStartMs, tEndMs, text }
  )), [{ track: "other", speaker: "小 A", tStartMs: 100, tEndMs: 500, text: "已保存的系统声音" }]);
});
