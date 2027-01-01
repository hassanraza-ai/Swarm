import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runUsage } from '../src/server/usage.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import * as workflow from '../src/server/workflow.js';
import { agentModes, runLimits } from '../src/shared/protocol.js';
import { attention } from '../src/web/rooms.js';

test('attempt and runtime budgets accept positive whole limits only', () => {
  for (const [attempts, minutes] of [[0, 1], [10001, 1], [1, 0], [1, 1441], [1.1, 3], [5, 0.1]]) {
    assert.equal(runLimits.safeParse({ attempts, minutes }).success, false);
  }
});

test('time limits fence late completions and spent slots survive restart and retries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-budget-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { name: 'Local', slots: 2, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] };
    const setup = {
      name: 'Reports', repository: 'local', objective: 'Check timing', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 1, minutes: 1 },
    };
    await store.setLocalRunner(registration);
    await assert.rejects(store.createProject(setup), /Update and pair/);
    let token = await store.setLocalRunner({ ...registration, timed: true });
    const project = await store.createProject(setup);
    const inspect = await store.claim(token);
    assert.ok(inspect && inspect.job.mode === 'inspect');
    await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      inspect.job.id, inspect.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
    const first = await store.claim(token);
    assert.ok(first && first.job.mode === 'delegate');
    const job = first.job.id;
    await store.transaction({ project }, async db => {
      const runner = await workflow.identifyRunner(db, token);
      const soon = new Date(Date.now() + 20000).toISOString();
      await db.query('UPDATE agent_attempts SET deadline=$1 WHERE job_id=$2', [soon, job]);
      const seconds = await workflow.heartbeat(db, runner, job, first.lease);
      assert.ok(seconds > 0 && seconds <= 20);
      assert.equal((await db.query('SELECT lease_until FROM jobs WHERE id=$1', [job])).rows[0].lease_until.toISOString(), soon);
      const past = new Date(0).toISOString();
      await db.query('UPDATE agent_attempts SET deadline=$1 WHERE job_id=$2', [past, job]);
      await db.query('UPDATE jobs SET lease_until=$1 WHERE id=$2', [past, job]);
    });
    await assert.rejects(store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      job, first.lease, { ok: false, error: 'late failure' })), /no longer owns/);
    await store.sweep();
    const blocked = await store.detail(project);
    assert.match(blocked.jobs.find(item => item.id === job)?.error ?? '', /time limit/);
    await store.transaction({ project }, db => workflow.retry(db, project, job, 1));
    assert.equal(await store.claim(token), null);
    assert.equal(attention(await store.summaries())[0].title, 'Review attempt limit');
    await store.stop();
    // Reopen a disposable pre-measurement package with a spent slot.
    const legacy = new DatabaseSync(join(blocked.project.packagePath!, 'project.sqlite'));
    try { legacy.exec('DROP TABLE attempt_measurements'); } finally { legacy.close(); }
    store = await LocalStore.open(root);
    token = await store.setLocalRunner({ ...registration, timed: true });
    assert.deepEqual((await store.detail(project)).project.budget, { ...setup.limits, used: 1, held: 1 });
    assert.equal(await store.claim(token), null);
    await store.transaction({ project }, db => workflow.raiseBudget(db, project, { generation: 1, previous: 1, attempts: 2 }));
    const second = await store.claim(token);
    assert.equal(second?.job.id, job);
    assert.equal(second?.job.attempt, 2);
    assert.equal((await store.detail(project)).project.budget?.used, 2);
    await store.transaction({ project }, db => workflow.cancel(db, project));
    await assert.rejects(store.transaction({ project }, db => workflow.requestRevision(db, project, 'again',
      { ...setup, limits: undefined })), /Retain agent limits/);
    const read = (generation: number) => store.transaction({ project, readOnly: true },
      db => runUsage(db, project, generation, 0));
    const writer = new DatabaseSync(join(blocked.project.packagePath!, 'project.sqlite'));
    try {
      writer.exec('BEGIN IMMEDIATE');
      const report = await read(1);
      assert.equal(report.total, 2);
      assert.deepEqual(report.attempts.map(row => row.attempt), [2, 1]);
      assert.deepEqual(report.groups, [{ mode: 'delegate', adapter: 'reference', runnerId: localRunnerId,
        used: 2, repeats: 1, provider: undefined }]);
    } finally {
      writer.close();
    }
    await store.transaction({ project }, db => workflow.requestRevision(db, project, 'new run'));
    await assert.rejects(read(1), /run changed/);
    assert.deepEqual(await read(2), { generation: 2, total: 0, groups: [], attempts: [], page: 0, pages: 1 });
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});
