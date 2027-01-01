import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { configSchema, registration } from '../src/runner/config.js';
import { perform } from '../src/runner/git.js';
import { poll } from '../src/runner/poll.js';
import { checked } from '../src/runner/process.js';
import { createApp } from '../src/server/app.js';
import { hire } from '../src/server/employees.js';
import { approve, retry } from '../src/server/workflow.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes, runnerJob } from '../src/shared/protocol.js';

test('a live discussion credential in task files or paths never reaches the project repository', async t => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-task-privacy-'));
  const store = await LocalStore.open(join(root, 'home'));
  t.after(async () => {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const config = (script: string) => configSchema.parse({
    server: 'http://127.0.0.1:8787', name: 'Local', publisher: true, workRoot: join(root, 'runner'),
    adapters: [{ name: 'custom', modes: agentModes, command: process.execPath, args: ['-e', `
      const fs = require('node:fs');
      const job = JSON.parse(fs.readFileSync(0, 'utf8'));
      const token = job.townHall.token;
      ${script}
      console.log(JSON.stringify({type:'result', result:{summary:'Ready', checks:[]}}));
    `] }],
  });
  await store.setLocalRunner(registration(config('')));
  const id = await store.createProject({
    name: 'Task privacy', repository: 'local', objective: 'Write a report', constraints: '', branch: 'main',
    lead: { runnerId: localRunnerId, adapter: 'custom' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
  });
  const localRepository = join((await store.detail(id)).project.packagePath!, 'repository');
  const git = (...args: string[]) => checked('git', args, 'Fixture Git', { cwd: localRepository });
  const base = await git('rev-parse', 'HEAD');
  let attempts = 0;
  let confirmations = 0;
  const run = (script: string) => perform(runnerJob.parse({
    version: 1, id: randomUUID(), attempt: ++attempts, label: 'Report', mode: 'implement', adapter: 'custom',
    project: { id, generation: 1, name: 'Report', repository: 'local', localRepository, branch: 'main',
      base, objective: 'Write a report', constraints: '' },
    input: { task: { id: 'report', role: 'writer', title: 'Report', dependsOn: [],
      instructions: 'Write a report', acceptance: ['Readable'] } },
  }), config(script), {
    townHall: { url: 'http://127.0.0.1:8787', token: randomBytes(32).toString('base64url') },
    signal: AbortSignal.timeout(15000), progress: () => {}, confirmLease: async () => { confirmations++; },
  });

  for (const script of [
    'fs.writeFileSync("report.txt", "private " + token)',
    'fs.writeFileSync("report.bin", Buffer.concat([Buffer.alloc(65530),Buffer.from(token),Buffer.alloc(3000000)]))',
    'fs.mkdirSync(token); fs.writeFileSync(token + "/notes.txt", "clean")',
    'fs.writeFileSync("report-" + token, "clean")',
    ...(process.platform === 'win32' ? [] : ['fs.symlinkSync(token, "report")']),
  ]) {
    await assert.rejects(run(script), { message: 'Task files included the live discussion credential' });
    assert.equal(confirmations, 0);
    assert.equal(await git('for-each-ref', 'refs/heads/swarm'), '');
  }
  const result = await run('fs.writeFileSync("report.txt", "clean")');
  assert.ok('ref' in result);
  assert.equal(confirmations, 1);
  assert.equal(await git('show', result.ref + ':report.txt'), 'clean');
  assert.equal(await git('rev-parse', result.ref + '^'), base);

  // An adapter cannot smuggle an unexamined parent into a later task.
  const other = await git('rev-parse', result.ref);
  await assert.rejects(run(`
    require('node:child_process').execFileSync('git', ['checkout', '--detach', '${other}']);
  `), /Implementation changed the task commit/);
  assert.equal(confirmations, 1);
  assert.equal(await git('for-each-ref', '--format=%(objectname)', 'refs/heads/swarm'), other);
});

test('a blocked task rotates its relay on retry and leaves both credentials out of the package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-retry-privacy-'));
  const store = await LocalStore.open(join(root, 'home'));
  const server = createServer().listen(0, '127.0.0.1');
  let runner: Promise<void> | undefined;
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await runner;
    server.closeAllConnections();
    server.close();
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  server.on('request', createApp(store, { origin }));
  const receipts = join(root, 'receipts');
  const script = `
    const fs = require('node:fs');
    const job = JSON.parse(fs.readFileSync(0, 'utf8'));
    const token = job.townHall.token;
    const fingerprint = require('node:crypto').createHash('sha256').update(token).digest('hex');
    fs.appendFileSync(${JSON.stringify(receipts)}, fingerprint + '\\n');
    fs.writeFileSync('report.txt', job.attempt === 1 ? 'private ' + token : 'approved');
    console.log(JSON.stringify({ type: 'result', result: { summary: 'Report written', checks: [] } }));
  `;
  const config = configSchema.parse({
    server: origin, name: 'Local', workRoot: join(root, 'runner'), publisher: true,
    adapters: [{ name: 'writer', command: process.execPath, args: ['-e', script], modes: ['implement'] }],
  });
  const auth = await store.setLocalRunner(registration(config));
  const employee = await store.transaction('catalog', db => hire(db, { name: 'Writer', title: 'Editor', managerId: null }));
  const project = await store.createProject({
    name: 'Report', repository: 'local', branch: 'main', objective: 'Write report', constraints: '',
    runnerIds: [localRunnerId], publisherId: localRunnerId, lead: { runnerId: localRunnerId, adapter: 'writer' },
    limits: { attempts: 2, minutes: 1 }, direct: {
      employeeId: employee.id, acceptance: ['Content approved'], check: {
        executable: 'node', args: ['-e', 'if(require("fs").readFileSync("report.txt","utf8")!=="approved")process.exit(1)'],
      },
    },
  });
  runner = poll(config, auth, stop.signal);
  const wait = async (phase: 'review' | 'blocked' | 'delivered') => {
    const deadline = Date.now() + 30000;
    for (;;) {
      const view = await store.detail(project);
      if (view.project.phase === phase) return view;
      assert.ok(Date.now() < deadline, 'Timed out waiting for ' + phase);
      await delay(100);
    }
  };
  const review = await wait('review');
  await store.transaction({ project }, db => approve(db, project, review.revisions[0].id,
    [{ roleId: 'assignee', employeeId: employee.id }]));
  const blocked = await wait('blocked');
  const failed = blocked.jobs.find(job => job.status === 'failed');
  assert.ok(failed);
  assert.equal(failed.error, 'Task files included the live discussion credential');

  // Compare fingerprints so the test never logs or stores a live credential.
  const audit = async (attempts: number) => {
    const fingerprints = (await readFile(receipts, 'utf8')).trim().split('\n');
    assert.equal(new Set(fingerprints).size, attempts);
    for (const name of ['project.json', 'history.jsonl', 'town-hall.jsonl', 'START_HERE.md', 'project.sqlite']) {
      const contents = await readFile(join(blocked.project.packagePath!, name), 'latin1');
      for (const match of contents.matchAll(/(?=([A-Za-z0-9_-]{43}))/g)) {
        assert.ok(!fingerprints.includes(createHash('sha256').update(match[1]).digest('hex')), name);
      }
    }
  };
  await audit(1);
  await store.transaction({ project }, db => retry(db, project, failed.id));
  const delivered = await wait('delivered');
  await audit(2);
  assert.ok(delivered.project.delivery);
  const report = await checked('git', ['show', delivered.project.delivery.sha + ':report.txt'],
    'Verify delivery', { cwd: join(delivered.project.packagePath!, 'repository') });
  assert.equal(report, 'approved');
});
