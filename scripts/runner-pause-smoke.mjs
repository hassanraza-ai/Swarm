// Run after npm run build. Use the real renewal timer and lease expiration on
// loopback with a local Node child process in place of a paid provider.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { configSchema, registration } from '../dist/runner/config.js';
import { poll } from '../dist/runner/poll.js';
import { createApp } from '../dist/server/app.js';
import { LocalStore, localRunnerId } from '../dist/server/local-store.js';
import { agentModes } from '../dist/shared/protocol.js';

test('computer pause stops a live adapter and resumes with exactly one new attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-abort-'));
  const store = await LocalStore.open(join(root, 'home'));
  const server = createServer().listen(0, '127.0.0.1');
  const controller = new AbortController();
  let runner;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    server.on('request', createApp(store, { origin }));
    const marker = join(root, 'observed');
    const script = `const fs = require('node:fs'), file = ${JSON.stringify(marker)};
      process.stdin.resume();
      const second = fs.existsSync(file);
      fs.appendFileSync(file, process.pid + '\\n');
      if (second) console.log(JSON.stringify({ type: 'result', result: {
        investigations: [], question: { prompt: 'Continue after pause?', options: ['Yes', 'No'] }
      }}));
      else setTimeout(() => process.exit(21), 93000);`;
    const config = configSchema.parse({
      server: origin, name: 'Local', publisher: true, workRoot: join(root, 'work'),
      adapters: [{ name: 'custom', modes: agentModes, command: process.execPath, args: ['-e', script] }],
    });
    const auth = await store.setLocalRunner(registration(config));
    const project = await store.createProject({
      name: 'Recovery', repository: 'local', objective: 'Check interruption', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'custom' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 2, minutes: 2 },
    });
    runner = poll(config, auth, controller.signal);
    const wait = async (ready, timeout, message) => {
      const deadline = Date.now() + timeout;
      while (!await ready()) {
        assert.ok(Date.now() < deadline, message);
        await delay(200);
      }
    };
    async function pids() {
      try { return (await readFile(marker, 'utf8')).trim().split('\n').map(Number); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    }
    await wait(async () => (await pids())[0], 25000, 'Adapter did not start');
    const [pid] = await pids();
    process.kill(pid, 0);
    const start = Date.now();
    const active = await store.previewRunner(localRunnerId);
    assert.equal(active.active, 1);
    assert.equal(active.rooms[0].budget.used, 1);
    await store.changeRunner(localRunnerId, { paused: true, version: 0, preview: active.preview });
    await wait(() => {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }, 26000, 'Adapter still running after two heartbeat intervals');
    console.log('Child stopped after %d ms', Date.now() - start);
    const stopping = await store.previewRunner(localRunnerId);
    assert.equal(stopping.active, 1);
    const resume = { paused: false, version: 1, preview: stopping.preview };
    await assert.rejects(store.changeRunner(localRunnerId, resume), /outstanding/);
    await wait(async () => !(await store.company()).active, 70000, 'Lease did not drain');
    console.log('Lease cleared after %d ms', Date.now() - start);
    assert.deepEqual(await pids(), [pid]);
    assert.equal((await store.company()).queued, 1);
    await assert.rejects(store.changeRunner(localRunnerId, resume), /affected work changed/);
    const ready = await store.previewRunner(localRunnerId);
    assert.equal(ready.queued, 1);
    assert.equal(ready.rooms[0].jobs[0].id, active.rooms[0].jobs[0].id);
    await store.changeRunner(localRunnerId, { ...resume, preview: ready.preview });
    await wait(async () => (await store.detail(project)).project.phase === 'owner_input', 25000, 'No recovered result');
    const view = await store.detail(project);
    assert.equal((await pids()).length, 2);
    assert.equal(view.project.budget.used, 2);
    assert.equal(view.project.question.prompt, 'Continue after pause?');
    assert.equal(view.jobs.find(job => job.mode === 'delegate').attempt, 2);
  } finally {
    controller.abort();
    await runner;
    server.closeAllConnections();
    server.close();
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
