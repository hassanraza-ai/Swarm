// Exercise five real local packages and a shared employee with two offline adapters.
// The first review process stops at a controlled checkpoint. No hosted provider is called.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { configSchema, registration } from '../dist/runner/config.js';
import { poll } from '../dist/runner/poll.js';
import { createApp } from '../dist/server/app.js';
import { LocalStore, localRunnerId } from '../dist/server/local-store.js';

if (process.argv[2] === '--review') {
  const root = process.argv[3];
  let text = '';
  for await (const part of process.stdin.setEncoding('utf8')) text += part;
  const { project, input, mode } = JSON.parse(text);
  assert.equal(mode, 'review');
  assert.equal(input.employee.name, 'Shared reviewer');
  assert.deepEqual(input.discussion.filter(p => p.kind === 'owner').map(p => p.text), ['Only ' + project.name]);
  const heading = 'Swarm demonstration · ' + project.name;
  assert.equal((await readFile('swarm-demo/direct.txt', 'utf8')).trim(), heading);
  if (!existsSync(join(root, 'started'))) {
    await writeFile(join(root, 'started'), project.id, { flag: 'wx' });
    const deadline = Date.now() + 90000;
    while (!existsSync(join(root, 'interrupt')) && Date.now() < deadline) await delay(100);
    process.exitCode = 21;
  } else {
    console.log(JSON.stringify({ type: 'result', result: {
      criteria: [{ passed: true, evidence: 'Verified the room-specific report heading.' }],
    } }));
  }
} else test('one employee reviews five rooms, survives a stopped process and moves providers within budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-reviewer-'));
  const store = await LocalStore.open(join(root, 'home'));
  const server = createServer().listen(0, '127.0.0.1');
  const stop = new AbortController();
  let runner;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    server.on('request', createApp(store, { origin }));
    const config = configSchema.parse({
      server: origin, name: 'Local', publisher: true, workRoot: join(root, 'work'), slots: 5,
      adapters: [{ name: 'reference', builtin: 'reference' },
        { name: 'probe', command: process.execPath, args: [fileURLToPath(import.meta.url), '--review', root], modes: ['review'] }],
    });
    const credential = await store.setLocalRunner(registration(config));
    const api = async (path, data, expected) => {
      const res = await fetch(origin + '/api/v1/' + path, {
        method: data ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
      });
      assert.ok(expected ? res.status === expected : res.ok, path + ' failed with ' + res.status);
      return res.json();
    };
    const waitFor = async (probe, label) => {
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const value = await probe();
        if (value) return value;
        await delay(300);
      }
      throw Error('Timed out waiting for ' + label);
    };
    const hire = name => api('employees', { name, title: 'Engineer' });
    const reviewer = await hire('Shared reviewer');
    const lead = { runnerId: localRunnerId, adapter: 'reference' };
    const review = { runnerId: localRunnerId, adapter: 'probe', employeeId: reviewer.id };
    const rooms = [];
    for (let i = 1; i <= 5; i++) {
      const worker = await hire('Writer ' + i);
      const name = 'Report ' + i;
      const { id } = await api('projects', {
        name, repository: 'local', branch: 'main', objective: 'Write the report heading', constraints: '',
        lead, runnerIds: [localRunnerId], publisherId: localRunnerId, limits: { attempts: 2, minutes: 3 },
        direct: { employeeId: worker.id, acceptance: ['Use the room heading'], check: {
          executable: 'node', args: ['-e', "require('node:assert').equal(require('node:fs').readFileSync('swarm-demo/direct.txt','utf8').trim()," +
            JSON.stringify('Swarm demonstration · ' + name) + ')'],
        } },
      });
      rooms.push({ id, name, worker, path: 'projects/' + id });
      await api('projects/' + id + '/town-hall', { text: 'Only ' + name });
    }
    const views = () => Promise.all(rooms.map(room => api(room.path)));
    runner = poll(config, credential, stop.signal);
    const plans = await waitFor(async () => {
      const batch = await views();
      return batch.every(v => v.project.phase === 'review') && batch;
    }, 'five proposals');
    for (const [i, room] of rooms.entries()) {
      await api(room.path + '/approve', { revisionId: plans[i].revisions[0].id,
        people: [{ roleId: 'assignee', employeeId: room.worker.id }], review });
    }
    const first = await waitFor(async () => {
      if (!existsSync(join(root, 'started'))) return;
      const tasks = (await api('board')).filter(card => card.employeeId === reviewer.id);
      if (tasks.length !== 5) return;
      assert.equal(tasks.filter(card => card.state === 'running').length, 1);
      assert.equal(tasks.filter(card => card.state === 'queued').length, 4);
      return rooms.find(room => room.id === tasks.find(card => card.state === 'running').projectId);
    }, 'one occupied and four queued reviews');
    assert.equal(await readFile(join(root, 'started'), 'utf8'), first.id);
    await writeFile(join(root, 'interrupt'), 'stop');
    const failed = await waitFor(async () => {
      const state = await api(first.path);
      return state.project.phase === 'blocked' && state;
    }, 'the controlled interruption');
    const job = failed.jobs.find(item => item.mode === 'review');
    const source = { revisionId: failed.revisions[0].id, jobId: job.id, status: 'failed', attempt: 1,
      from: { runnerId: localRunnerId, adapter: 'probe' } };
    const { version, destinations } = await api(first.path + '/transfer/options', source);
    const target = destinations.find(d => d.adapter === 'reference');
    assert.equal(target.manifest.provider, 'reference');
    const change = { ...source, version, confirmed: true, to: { ...lead, manifest: target.manifest } };
    await api(first.path + '/transfer', change);
    await api(first.path + '/transfer', change, 409);
    const held = await waitFor(async () => {
      const batch = await views();
      return batch.filter(v => v.project.phase === 'delivered').length === 4 && batch.find(v => v.project.id === first.id);
    }, 'unaffected deliveries');
    assert.equal(held.project.budget.held, 1);
    assert.equal(held.project.budget.used, 2);
    assert.equal(held.jobs.find(item => item.id === job.id).attempt, 1);
    assert.equal(held.reviewer.id, reviewer.id);
    await api(first.path + '/budget', { generation: 1, previous: 2, attempts: 3 });
    const final = await waitFor(async () => {
      const batch = await views();
      return batch.every(v => v.project.phase === 'delivered') && batch;
    }, 'all deliveries');
    for (const v of final) {
      const repo = join(v.project.packagePath, 'repository');
      const heading = execFileSync('git', ['-C', repo, 'show', v.project.delivery.sha + ':swarm-demo/direct.txt'], { encoding: 'utf8' });
      assert.equal(heading.trim(), 'Swarm demonstration · ' + v.project.name);
      assert.equal(v.reviewer.id, reviewer.id);
      assert.equal(v.jobs.filter(j => j.mode === 'deliver').length, 1);
      const retry = v.jobs.find(j => j.mode === 'review');
      const changed = v.project.id === first.id;
      assert.equal(retry.adapter, changed ? 'reference' : 'probe');
      assert.equal(retry.attempt, changed ? 2 : 1);
      assert.deepEqual(v.discussion.filter(p => p.kind === 'owner').map(p => p.text), ['Only ' + v.project.name]);
    }
    const usage = await api('company/usage');
    assert.equal(usage.used, 11);
    assert.equal(usage.repeats, 1);
    assert.equal(usage.employees.find(p => p.employeeId === reviewer.id).used, 6);
    assert.equal(usage.providers.find(p => p.provider === 'reference').used, 6);
    assert.equal(usage.providers.find(p => p.provider === 'process').used, 5);
    console.log('Five checked Git deliveries, one transferred review and 11 recorded attempts');
  } finally {
    stop.abort();
    await runner;
    server.close();
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
