import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { disposeVoiceprintWorker, embedViaChild } from './embed-run.ts';

const workerPath = fileURLToPath(new URL('./worker.ts', import.meta.url));

function workerHarness(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(disposeVoiceprintWorker);

  const launched = [];
  const killed = [];
  let onRequest;
  const fork = () => {
    const child = new EventEmitter();
    child.pid = launched.length + 1;
    launched.push(child.pid);
    child.kill = () => {
      killed.push(child.pid);
      child.emit('exit', 0);
    };
    child.postMessage = ({ id }) => onRequest(child, id);
    return child;
  };

  return {
    launched,
    killed,
    embed(reply) {
      onRequest = reply;
      return embedViaChild(new Float32Array([0.5]), 'fixture-model', { fork, workerPath });
    },
  };
}

test('a reused voice worker ignores a delayed reply from its previous request', async t => {
  const { embed, launched, killed } = workerHarness(t);
  let emitDelayedReply;
  const first = await embed((child, id) => {
    const reply = { id, ok: true, embedding: [1, 0] };
    emitDelayedReply = () => child.emit('message', reply);
    emitDelayedReply();
  });
  assert.deepEqual(first, Float32Array.of(1, 0));

  const second = await embed((child, id) => {
    emitDelayedReply();
    child.emit('message', { id, ok: true, embedding: [0, 1] });
  });
  assert.deepEqual(launched, [1], 'both requests use the same utility process');
  assert.deepEqual(second, Float32Array.of(0, 1));
  assert.deepEqual(killed, []);
});

test('a voice worker is killed once after ten seconds of inactivity and replaced on demand', async t => {
  const { embed, launched, killed } = workerHarness(t);
  const reply = (child, id) => child.emit('message', { id, ok: true, embedding: [1, 0] });

  await embed(reply);
  t.mock.timers.tick(9_000);
  await embed(reply);
  t.mock.timers.tick(9_999);
  assert.deepEqual(killed, []);
  t.mock.timers.tick(1);
  assert.deepEqual(killed, [1]);

  t.mock.timers.tick(10_000);
  assert.deepEqual(killed, [1]);
  assert.deepEqual(launched, [1]);
  assert.deepEqual(await embed(reply), Float32Array.of(1, 0));
  assert.deepEqual(launched, [1, 2]);
  assert.deepEqual(killed, [1]);
});
