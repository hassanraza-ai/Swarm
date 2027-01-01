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

test('a selective pause keeps just the reviewed run and never grants another room or revision its exception', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-keep-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { name: 'Local', slots: 3, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] };
    let token = await store.setLocalRunner(registration);
    const setup = {
      name: 'Website', repository: 'local', objective: 'Queue two rooms', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    };
    const project = await store.createProject(setup);
    const other = await store.createProject(setup);
    const first = await store.claim(token);
    const second = await store.claim(token);
    assert.ok(first && second && first.job.project.id === project && second.job.project.id === other);
    const heartbeat = (claim: typeof first) => store.transaction({ project: claim.job.project.id }, async db =>
      workflow.heartbeat(db, await workflow.identifyRunner(db, token), claim.job.id, claim.lease));
    const keep = { id: project, generation: 1 };
    const select = { version: 0, paused: true, keep };
    const { preview } = await store.previewCompany();
    await assert.rejects(store.company(select), /Review/);
    await assert.rejects(store.company({ ...select, preview, keep: { ...keep, generation: 2 } }), /current run/);
    await assert.rejects(store.company({ ...select, preview, paused: false }), /changed/);
    const selected = await store.company({ ...select, preview });
    assert.deepEqual(selected.keep, { ...keep, name: 'Website' });
    await heartbeat(first);
    await assert.rejects(heartbeat(second), /Company paused/);
    await assert.rejects(store.company({ version: 1, paused: false, preview: (await store.previewCompany()).preview }), /outstanding/);
    await store.transaction({ project: other }, db => db.query("UPDATE jobs SET lease_until=$1", [new Date(0).toISOString()]));
    await store.sweep();
    const late = await store.createProject({ ...setup, name: 'Late addition' });
    assert.equal(await store.claim(token), null);
    const paused = await store.previewCompany();
    assert.equal(paused.active, 1);
    assert.equal(paused.queued, 2);
    assert.ok(paused.rooms.some(room => room.id === late));
    await assert.rejects(store.company({ version: 1, paused: false }), /Review/);
    // The exempt lease never lost permission and must not delay a resume.
    await store.company({ version: 1, paused: false, preview: paused.preview });
    await heartbeat(first);
    await store.company({ ...select, version: 2, preview: (await store.previewCompany()).preview });
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    assert.deepEqual((await store.company()).keep, selected.keep);
    const restarted = await store.claim(token);
    assert.ok(restarted && restarted.job.project.id === project);
    await assert.rejects(heartbeat(first), /no longer/);
    await heartbeat(restarted);
    await store.transaction({ project }, db => workflow.cancel(db, project));
    await store.transaction({ project }, db => workflow.requestRevision(db, project, 'New scope'));
    assert.equal((await store.detail(project)).project.generation, 2);
    assert.equal(await store.claim(token), null);
    const full = await store.company({ version: 3, paused: true });
    assert.deepEqual(full, { version: 4, paused: true, active: 0, queued: 3, publishing: 0 });
    assert.equal((await store.company()).keep, undefined);
    await assert.rejects(store.company({ ...select, version: 4, preview: (await store.previewCompany()).preview }), /changed/);
    assert.equal(await store.claim(token), null);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a computer pause fences leases across packages, token rotation and selective company resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-computer-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { name: 'Local', slots: 2, publisher: true, timed: true as const,
      adapters: [{ name: 'reference', modes: [...agentModes] }] };
    let token = await store.setLocalRunner(registration);
    const setup = {
      name: 'Reports', repository: 'local', objective: 'Monitor work', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 2, minutes: 5 },
    };
    const project = await store.createProject(setup);
    const inspect = await store.claim(token);
    assert.ok(inspect && inspect.job.mode === 'inspect');
    await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      inspect.job.id, inspect.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
    const job = await store.claim(token);
    assert.ok(job && job.job.mode === 'delegate');
    const original = await store.previewRunner(localRunnerId);
    assert.equal(original.active, 1);
    assert.equal(original.queued, 0);
    assert.equal(original.rooms[0].jobs[0].id, job.job.id);
    assert.deepEqual(original.rooms[0].budget, { ...setup.limits, used: 1 });
    assert.ok(!JSON.stringify(original).includes(job.lease));
    const accounts = await store.createProject({ ...setup, name: 'Accounts' });
    await assert.rejects(store.changeRunner(localRunnerId, { version: 0, paused: true, preview: original.preview }),
      /affected work changed/);
    const plan = await store.previewRunner(localRunnerId);
    assert.equal(plan.queued, 1);
    assert.equal(plan.paused, false);
    const pause = { version: 0, paused: true, preview: plan.preview }, resume = { version: 1, paused: false };
    assert.deepEqual(await store.changeRunner(localRunnerId, pause), { version: 1, paused: true });
    await assert.rejects(store.changeRunner(localRunnerId, pause), /changed/);
    const held = await store.previewRunner(localRunnerId);
    await assert.rejects(store.changeRunner(localRunnerId, { ...resume, preview: held.preview }), /outstanding/);
    assert.equal(await store.claim(token), null);
    await store.company({ version: 0, paused: true, keep: { id: project, generation: 1 },
      preview: (await store.previewCompany()).preview });
    const selective = await store.previewRunner(localRunnerId);
    assert.equal(selective.rooms.find(room => room.id === accounts)?.companyHold, true);
    assert.equal(selective.rooms.find(room => room.id === project)?.companyHold, false);
    await assert.rejects(store.changeRunner(localRunnerId, { ...resume, preview: held.preview }), /affected work changed/);
    const heartbeat = () => store.transaction({ project }, async db =>
      workflow.heartbeat(db, await workflow.identifyRunner(db, token), job.job.id, job.lease));
    await assert.rejects(heartbeat(), /Computer paused/);
    await assert.rejects(store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      job.job.id, job.lease, { ok: false, error: 'Old result' })), /Computer paused/);
    await store.transaction({ project }, db => db.query("UPDATE jobs SET lease_until=$1 WHERE status='running'", [new Date(0).toISOString()]));
    await store.sweep();
    assert.equal((await store.company()).queued, 2);
    assert.equal((await store.detail(project)).project.budget?.used, 1);
    const ready = await store.previewRunner(localRunnerId);
    assert.equal(ready.active, 0);
    assert.equal(ready.queued, 2);
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    assert.deepEqual((await store.transaction('catalog', workflow.runners))[0].control, { version: 1, paused: true });
    assert.equal(await store.claim(token), null);
    assert.deepEqual(await store.previewRunner(localRunnerId), ready);
    assert.deepEqual(await store.changeRunner(localRunnerId, { ...resume, preview: ready.preview }),
      { version: 2, paused: false });
    await assert.rejects(store.changeRunner(localRunnerId, pause), /changed/);
    const next = await store.claim(token);
    assert.equal(next?.job.id, job.job.id);
    assert.equal(next?.job.attempt, 2);
    assert.equal((await store.detail(project)).project.budget?.used, 2);
    assert.equal(await store.claim(token), null);
    await assert.rejects(heartbeat(), /no longer owns/);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});
