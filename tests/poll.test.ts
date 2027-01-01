import assert from 'node:assert/strict';
import test from 'node:test';
import { createReader } from '../src/web/poll.js';

function pendingRead() {
  const requests: { signal: AbortSignal; resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const read = (signal: AbortSignal) => new Promise<string>((resolve, reject) => requests.push({ signal, resolve, reject }));
  return { requests, read };
}

test('manual reads supersede older snapshots and poll ticks do not pile up', async () => {
  const { requests, read } = pendingRead();
  const seen: string[] = [];
  const reader = createReader(read, value => seen.push(value), () => seen.push('error'));
  const first = reader.refresh();
  await reader.refresh(false);
  assert.equal(requests.length, 1);
  const second = reader.refresh();
  assert.ok(requests[0].signal.aborted);
  requests[1].resolve('new');
  await second;
  requests[0].resolve('old');
  await first;
  assert.deepEqual(seen, ['new']);
});

test('a stalled read expires even when transport ignores abort and a fresh poll can recover', async () => {
  const { requests, read } = pendingRead();
  const seen: string[] = [];
  const reader = createReader(read, value => seen.push(value), () => seen.push('stale'), 10);
  await reader.refresh();
  assert.ok(requests[0].signal.aborted);
  const retry = reader.refresh(false);
  requests[1].resolve('live');
  await retry;
  requests[0].reject(new Error('Late error'));
  assert.deepEqual(seen, ['stale', 'live']);
});

test('offline and logout fence responses even after parsing, without reviving a stopped reader', async () => {
  const { requests, read } = pendingRead();
  const seen: string[] = [];
  const reader = createReader(read, value => seen.push(value), () => seen.push('offline'));
  const pending = reader.refresh();
  requests[0].resolve('old');
  reader.offline();
  await pending;
  const reconnect = reader.refresh();
  requests[1].resolve('live');
  await reconnect;
  const priorSession = reader.refresh();
  reader.stop();
  requests[2].resolve('previous user');
  await priorSession;
  await reader.refresh();
  reader.offline();
  assert.deepEqual(seen, ['offline', 'live']);
  assert.equal(requests.length, 3);
});

test('commits during a slow read queue one refresh without starving it or reviving old rooms', async () => {
  const { requests, read } = pendingRead();
  const seen: string[] = [];
  const reader = createReader(read, value => seen.push(value), () => seen.push('error'));
  const original = reader.refresh();
  reader.invalidate();
  reader.invalidate();
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].signal.aborted);
  requests[0].resolve('snapshot');
  await original;
  assert.equal(requests.length, 2);
  reader.invalidate();
  const manual = reader.refresh();
  assert.ok(requests[1].signal.aborted);
  requests[2].resolve('manual');
  await manual;
  assert.equal(requests.length, 3);
  reader.invalidate();
  reader.invalidate();
  reader.stop();
  requests[3].resolve('discard');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 4);
  assert.deepEqual(seen, ['snapshot', 'manual']);
});
