import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildWavHeader } from "../store/wav.ts";
import { saveCheckpoint, transcribeFile } from "./file-asr.ts";

test("transcribeFile polls quickly, backs off after 60 seconds, and stops on success", async t => {
  const root = mkdtempSync(join(tmpdir(), "earshot-asr-poll-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = join(root, "system.wav");
  const checkpointPath = join(root, "task.json");
  const inputKey = "a".repeat(64);
  writeFileSync(filePath, Buffer.concat([buildWavHeader(64), Buffer.alloc(64)]));
  saveCheckpoint(checkpointPath, { key: inputKey, stage: "poll", taskId: "task-1", updatedAt: Date.now() });

  const waitsMs = [];
  const pollTimesMs = [];
  let elapsedMs = 0;
  let downloads = 0;
  const resultUrl = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result.json";
  const rows = await transcribeFile({
    apiKey: "fixture-only",
    filePath,
    checkpointPath,
    inputKey,
    diarize: false,
    sleep: async ms => {
      waitsMs.push(ms);
      elapsedMs += ms;
    },
    fetchImpl: async url => {
      if (new URL(url).pathname === "/api/v1/tasks/task-1") {
        pollTimesMs.push(elapsedMs);
        if (pollTimesMs.length < 34) return Response.json({ output: { task_status: "PENDING" } });
        if (pollTimesMs.length === 34) {
          return Response.json({ output: { task_status: "SUCCEEDED", results: [{ transcription_url: resultUrl }] } });
        }
      }
      if (url === resultUrl) {
        downloads += 1;
        return Response.json({ sentences: [{ begin_time: 9, text: "完成" }] });
      }
      return new Response(null, { status: 400 });
    },
  });

  assert.deepEqual(rows, [{ tStartMs: 9, text: "完成" }]);
  assert.deepEqual(waitsMs.slice(0, 3), [400, 800, 1200], "initial polling waits in milliseconds");
  assert.deepEqual(waitsMs.slice(3, 32), Array(29).fill(2000), "two-second waits until 60 seconds have elapsed");
  assert.equal(pollTimesMs[31], 60_400, "first poll after crossing 60 seconds");
  assert.deepEqual(waitsMs.slice(32), [4000, 4000], "four-second waits after crossing 60 seconds, ending at success");
  assert.equal(pollTimesMs.length, 34);
  assert.equal(pollTimesMs.at(-1), 68_400);
  assert.equal(downloads, 1);
});
