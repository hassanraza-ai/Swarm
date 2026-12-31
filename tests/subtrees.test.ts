import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import * as workflow from '../src/server/workflow.js';
import { agentModes, type Plan } from '../src/shared/protocol.js';

test('one failed assignment blocks its dependants while an independent chain runs to completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-subtrees-'));
  const store = await LocalStore.open(root);
  try {
    const agent = { runnerId: localRunnerId, adapter: 'reference' };
    const token = await store.setLocalRunner({ name: 'PC', slots: 1, publisher: true,
      adapters: [{ name: agent.adapter, modes: [...agentModes] }] });
    const project = await store.createProject({ name: 'CSV', repository: 'local', branch: 'main',
      objective: 'Export', constraints: '', lead: agent, publisherId: localRunnerId, runnerIds: [localRunnerId] });
    const task = (id: string, ...dependsOn: string[]) =>
      ({ id, title: id, instructions: id, acceptance: ['tested'], role: 'developer', dependsOn });
    const plan: Plan = { summary: 'Test plan', teams: [{ id: 'dev', name: 'Dev', mission: 'Build' }],
      roles: [{ id: 'developer', team: 'dev', title: 'Developer', agent }],
      checks: [{ executable: 'node', args: ['--version'] }],
      tasks: [task('api'), task('ui'), task('docs', 'api'), task('labels', 'ui'), task('release', 'docs', 'labels')] };
    const revision = randomUUID();
    await store.transaction({ project }, async db => {
      await db.query("UPDATE jobs SET status='done'");
      await db.query("UPDATE projects SET phase='review'");
      await db.query('INSERT INTO revisions(id,project_id,generation,number,plan) VALUES($1,$2,1,1,$3)', [revision, project, plan]);
      await workflow.approve(db, project, revision);
    });
    const claim = async () => {
      const item = await store.claim(token);
      assert.ok(item);
      return item;
    };
    const complete = async (item: Awaited<ReturnType<typeof claim>>, fail = false) => {
      const task = item.job.input.task!.id;
      await store.transaction({ project }, async db =>
        workflow.complete(db, await workflow.identifyRunner(db, token), item.job.id, item.lease,
          fail ? { ok: false, error: 'Fixture failure' } : { ok: true, result: {
            task, ref: 'swarm/' + project + '/1/' + task + '/' + item.job.attempt,
            sha: 'a'.repeat(40), summary: 'Ready', checks: [],
          } }));
    };
    const failed = await claim();
    await complete(failed, true);
    const broken = failed.job.input.task!.id;
    const [summary] = await store.summaries();
    assert.deepEqual(summary.blocker, { label: broken, count: 1, affected: 2, employeeId: undefined, taskKey: revision + '/' + broken });
    const cards = await store.board();
    assert.equal(cards.filter(card => card.state === 'held').length, 2);
    assert.equal(cards.filter(card => card.state === 'queued').length, 1);
    const separate = await claim();
    assert.notEqual(separate.job.input.task?.id, broken);
    await complete(separate);
    const child = await claim();
    assert.equal(child.job.input.task?.id, broken === 'api' ? 'labels' : 'docs');
    await complete(child);
    assert.equal(await store.claim(token), null);
    assert.equal((await store.detail(project)).project.phase, 'blocked');
    await assert.rejects(store.transaction({ project }, db => workflow.retry(db, project, failed.job.id, 0)), /Attempt changed/);
    await store.transaction({ project }, db => workflow.retry(db, project, failed.job.id, 1));
    const retry = await claim();
    assert.equal(retry.job.id, failed.job.id);
    assert.equal(retry.job.attempt, 2);
    await complete(retry);
    await complete(await claim());
    const release = await claim();
    assert.equal(release.job.input.task?.id, 'release');
    assert.equal(release.job.input.commits?.length, 4);
    await complete(release);
    assert.equal((await claim()).job.mode, 'deliver');
    assert.equal((await store.detail(project)).jobs.filter(item => item.mode === 'deliver').length, 1);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});
