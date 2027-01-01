import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import * as workflow from '../src/server/workflow.js';
import { agentModes } from '../src/shared/protocol.js';

test('company pause fences current work, holds other rooms and survives restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-control-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { name: 'Local', slots: 2, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] };
    let token = await store.setLocalRunner(registration);
    const setup = {
      name: 'Reports', repository: 'local', objective: 'Pause both rooms', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    };
    const project = await store.createProject(setup);
    await store.createProject({ ...setup, name: 'Website' });
    const claim = await store.claim(token);
    assert.ok(claim && claim.job.project.id === project);
    const impact = await store.previewCompany();
    assert.equal(impact.version, 0);
    assert.equal(impact.active, 1);
    assert.equal(impact.queued, 1);
    assert.equal(impact.rooms.length, 2);
    assert.equal(impact.rooms.find(room => room.id === project)?.jobs[0].id, claim.job.id);
    assert.ok(!JSON.stringify(impact).includes(claim.lease));
    assert.ok(!JSON.stringify(impact).includes(setup.objective));
    assert.deepEqual(await store.previewCompany(), impact);
    assert.equal((await store.company()).paused, false);
    const pause = { paused: true, version: 0 };
    assert.deepEqual(await store.company(pause), { version: 1, paused: true, active: 1, queued: 1, publishing: 0 });
    await assert.rejects(store.company(pause), /changed/);
    const resume = { version: 1, paused: false };
    await assert.rejects(store.company(resume), /outstanding leases/);
    assert.equal(await store.claim(token), null);
    await assert.rejects(store.transaction({ project }, async db => workflow.heartbeat(db, await workflow.identifyRunner(db, token),
      claim.job.id, claim.lease)), /Company paused/);
    await assert.rejects(store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      claim.job.id, claim.lease, { ok: true, result: { sha: 'a'.repeat(40) } })), /Company paused/);
    await store.transaction({ project }, db => db.query("UPDATE jobs SET lease_until=$1 WHERE status='running'", [new Date(0).toISOString()]));
    await store.sweep();
    assert.equal((await store.company()).queued, 2);
    const before = await store.previewCompany();
    assert.notEqual(before.preview, impact.preview);
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    assert.equal(await store.claim(token), null);
    assert.deepEqual(await store.company(), { version: 1, paused: true, active: 0, queued: 2, publishing: 0 });
    assert.deepEqual(await store.previewCompany(), before);
    // A different assignment with matching counts must invalidate the decision.
    await store.transaction({ project }, db => db.query("UPDATE jobs SET label='Reinspect repository' WHERE id=$1", [claim.job.id]));
    const after = await store.previewCompany();
    assert.equal(after.queued, before.queued);
    assert.notEqual(after.preview, before.preview);
    await assert.rejects(store.company({ ...resume, preview: before.preview }), /affected work changed/);
    assert.equal((await store.company()).paused, true);
    assert.deepEqual(await store.company({ ...resume, preview: after.preview }),
      { version: 2, paused: false, active: 0, queued: 2, publishing: 0 });
    const claims = await Promise.all([store.claim(token), store.claim(token)]);
    const retry = claims.find(item => item?.job.id === claim.job.id);
    assert.equal(retry?.job.attempt, 2);
    assert.equal((await store.company()).active, 2);
    await assert.rejects(store.transaction({ project }, async db => workflow.heartbeat(db, await workflow.identifyRunner(db, token),
      claim.job.id, claim.lease)), /no longer owns/);
    await assert.rejects(store.company(pause), /changed/);
    const history = await store.transaction('catalog', db => db.query('SELECT version,paused FROM control_history ORDER BY version'));
    assert.deepEqual(history.rows, [{ version: 1, paused: true }, { version: 2, paused: false }]);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});
