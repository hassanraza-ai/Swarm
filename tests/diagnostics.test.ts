import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { configSchema, registration } from '../src/runner/config.js';
import { poll } from '../src/runner/poll.js';
import { createApp } from '../src/server/app.js';
import { history } from '../src/server/history.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes } from '../src/shared/protocol.js';
import test from 'node:test';
import { runAdapter } from '../src/runner/adapter.js';
import { checked } from '../src/runner/process.js';
import { adapterJob } from '../src/shared/protocol.js';

const token = 'hall-'.padEnd(43, 'x');
const marker = 'private-note';
const job = adapterJob.parse({
  version: 1, attempt: 1, id: randomUUID(), mode: 'investigate', label: 'Audit', adapter: 'custom',
  workspace: process.cwd(), townHall: { url: 'http://127.0.0.1:8000', token },
  project: { id: randomUUID(), name: 'Audit', repository: 'local', branch: 'main', base: null, generation: 1,
    objective: 'Review', constraints: '' }, input: {},
});
function run(script: string, published: string[] = []) {
  return runAdapter({ name: 'custom', modes: ['investigate'], command: process.execPath, args: ['-e', script] },
    job, AbortSignal.timeout(8000), text => published.push(text), post => published.push(post.text));
}

test('command failures retain operation and exit code without child output, arguments or paths', async () => {
  for (const write of ['log', 'error']) {
    await assert.rejects(checked(process.execPath, ['-e', 'console.' + write + '("' + marker + '");process.exitCode=17'],
      'Verification check 1'), { message: 'Verification check 1 failed (exit 17)' });
  }
  await assert.rejects(checked(join(process.cwd(), marker, 'missing'), [], 'Adapter'),
    (error: Error) => /Adapter/.test(error.message) && !error.message.includes(marker));
  const signal = AbortSignal.abort(new Error('Lease lost'));
  await assert.rejects(checked(process.execPath, [], 'Adapter', { signal }), reason => reason === signal.reason);
});

test('malformed and failed custom processes never echo child diagnostics or parser excerpts', async () => {
  await assert.rejects(run('console.error("' + marker + '");process.exitCode=7'), { message: 'custom adapter failed (exit 7)' });
  for (const data of [marker, '{"type":"result","result":"' + marker + '"}',
    '{"type":"result","result":{}}\n' + marker, 'x'.repeat(2200) + marker]) {
    await assert.rejects(run('console.log(' + JSON.stringify(data) + ')'),
      (error: Error) => /adapter/i.test(error.message) && !error.message.includes(marker));
  }
});

test('live discussion credentials cannot be echoed by structured adapter events', async () => {
  const published: string[] = [];
  for (const event of [
    { type: 'progress', message: token }, { type: 'message', text: token },
    { type: 'result', result: { summary: 'Hello ' + token, findings: [] } },
  ]) {
    await assert.rejects(run('console.log(JSON.stringify(' + JSON.stringify(event) + '))', published),
      (error: Error) => /credential/i.test(error.message) && !error.message.includes(token));
  }
  const clean = { summary: 'Verified', findings: ['Passed'] };
  const events = [{ type: 'progress', message: 'Inspecting' }, { type: 'message', text: 'Ready' },
    { type: 'result', result: clean }];
  assert.deepEqual(await run('for(const e of ' + JSON.stringify(events) + ')console.log(JSON.stringify(e))', published), clean);
  assert.deepEqual(published, ['Inspecting', 'Ready']);
});

test('a failed process blocks its job without copying diagnostics into project history or package exports', {
  timeout: 45000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-diagnostic-'));
  const store = await LocalStore.open(join(root, 'home'));
  const server = createServer().listen(0, '127.0.0.1');
  const controller = new AbortController();
  let runner: Promise<void> | undefined;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    server.on('request', createApp(store, { origin }));
    const config = configSchema.parse({
      server: origin, name: 'Local', publisher: true, workRoot: join(root, 'work'),
      adapters: [{ name: 'custom', modes: agentModes, command: process.execPath,
        args: ['-e', 'process.stdin.resume();console.error("' + marker + '");process.exitCode=19'] }],
    });
    const auth = await store.setLocalRunner(registration(config));
    const project = await store.createProject({
      name: 'Diagnostics', repository: 'local', objective: 'Check failure handling', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'custom' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 3, minutes: 1 },
    });
    runner = poll(config, auth, controller.signal);
    const deadline = Date.now() + 25000;
    let view = await store.detail(project);
    while (view.project.phase !== 'blocked') {
      assert.ok(Date.now() < deadline, 'Expected a blocked assignment');
      await delay(100);
      view = await store.detail(project);
    }
    assert.equal(view.jobs.find(j => j.status === 'failed')?.error, 'custom adapter failed (exit 19)');
    const page = await store.transaction({ project, readOnly: true }, db => history(db, project));
    assert.ok(page.events.some(e => e.message.includes('custom adapter failed (exit 19)')));
    assert.ok(!JSON.stringify([view, page]).includes(marker));
    for (const file of ['project.json', 'history.jsonl', 'town-hall.jsonl', 'START_HERE.md']) {
      assert.ok(!(await readFile(join(view.project.packagePath!, file), 'utf8')).includes(marker), file);
    }
  } finally {
    controller.abort();
    await runner;
    server.closeAllConnections();
    server.close();
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
