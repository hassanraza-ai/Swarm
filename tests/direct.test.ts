import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { hire, manageEmployee } from '../src/server/employees.js';
import * as workflow from '../src/server/workflow.js';
import { manifest } from '../src/runner/config.js';
import { projectSetup, type Registration } from '../src/shared/protocol.js';
import { readPolicy, savePolicy, restriction } from '../src/server/employee-access.js';
import { standardPolicy, employeePolicy } from '../src/shared/employee-policy.js';
import { desksFor } from '../src/web/desks.js';

const writer = { name: 'writer', builtin: 'reference' } as const;
const registration: Registration = { name: 'PC', timed: true, slots: 1, publisher: true,
  adapters: [{ name: writer.name, manifest: manifest(writer), modes: ['implement'] },
    { name: 'judge', modes: ['review'] }] };
const lead = { runnerId: localRunnerId, adapter: writer.name };
const brief = {
  name: 'Export CSV', repository: 'local', branch: 'main', objective: 'Export visible columns',
  constraints: 'Do not include hidden columns', runnerIds: [localRunnerId], publisherId: localRunnerId, lead,
  limits: { attempts: 1, minutes: 5 },
};
const task = { employeeId: randomUUID(), acceptance: ['All visible columns'], check: { executable: 'npm', args: ['test'] } };

test('direct assignments require a bounded checklist and a structured verification command', () => {
  for (const direct of [{ ...task, acceptance: [] }, { ...task, acceptance: Array(13).fill('criterion') },
    { ...task, check: { executable: 'npm test', args: [] } }, { ...task, check: undefined }, { ...task, autoApprove: true }]) {
    assert.equal(projectSetup.safeParse({ ...brief, direct }).success, false);
  }
});

test('a direct task binds the approved scope, provider and employee across revision and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-direct-'));
  let store = await LocalStore.open(root);
  try {
    const employ = (name: string) => store.transaction('catalog', db => hire(db, { name, title: 'Engineer', managerId: null }));
    const employee = await employ('Sam'), other = await employ('Kai');
    const direct = { ...task, employeeId: employee.id };
    const setup = { ...brief, direct };
    await store.setLocalRunner({ ...registration, timed: undefined });
    await assert.rejects(store.createProject(setup), /time limits/);
    let token = await store.setLocalRunner(registration);
    await assert.rejects(store.createProject(brief), /lead adapter/);
    await assert.rejects(store.createProject({ ...setup, limits: undefined }), /attempt and time/);
    await assert.rejects(store.createProject({ ...setup, direct: task }), /active employee/);
    await assert.rejects(store.createProject({ ...setup, lead: { ...lead, adapter: 'judge' } }), /implementation adapter/);
    await assert.rejects(store.createProject({ ...setup, lead: { ...lead, runnerId: randomUUID() } }), /implementation adapter/);
    const project = await store.createProject(setup);
    const inspect = async () => {
      const item = await store.claim(token);
      assert.ok(item?.job.mode === 'inspect');
      await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
        item.job.id, item.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
      assert.equal(await store.claim(token), null);
      const view = await store.detail(project);
      assert.equal(view.project.phase, 'review');
      assert.equal(view.project.budget?.used, 0);
      assert.deepEqual(desksFor(view, []).map(desk => desk.id), ['assignee']);
      assert.deepEqual(view.revisions[0].plan.checks, [direct.check]);
      return view.revisions[0];
    };
    const first = await inspect();
    const people = [{ roleId: 'assignee', employeeId: employee.id }];
    const approve = (id: string, staffing = people) => store.transaction({ project }, db =>
      workflow.approve(db, project, id, staffing));
    await assert.rejects(approve(first.id, []), /original assignee/);
    await assert.rejects(approve(first.id, [{ roleId: 'assignee', employeeId: other.id }]), /original assignee/);
    await assert.rejects(store.transaction({ project }, db => workflow.approve(db, project, first.id, people, undefined,
      { employeeId: employee.id, runnerId: localRunnerId, adapter: 'judge' })), /cannot implement/);
    const pause = (paused: boolean) => store.transaction('catalog', db => manageEmployee(db, employee.id, { type: 'pause', paused }));
    await pause(true);
    await assert.rejects(approve(first.id), /active employee/);
    await pause(false);
    await store.setLocalRunner({ ...registration, adapters: [
      { ...registration.adapters[0], manifest: manifest({ name: 'writer', builtin: 'codex' }) }, registration.adapters[1],
    ] });
    await assert.rejects(approve(first.id), /providers changed/);
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    await assert.rejects(store.transaction({ project }, db => workflow.requestRevision(db, project, 'Revise')), /revised assignment/);
    const revised = { ...setup, objective: 'Export selected rows' };
    await store.transaction({ project }, db => workflow.requestRevision(db, project, 'Change rows', revised));
    const second = await inspect();
    assert.equal(second.number, 2);
    await assert.rejects(approve(first.id), /no longer/);
    const allow = (version: number, implement: boolean) => store.transaction('catalog', db => savePolicy(db, employee.id, {
      version, rules: { ...standardPolicy.rules, minutes: 5, implement, computers: [localRunnerId] },
    }));
    const policy = await allow(0, false);
    await assert.rejects(approve(second.id), /type of work/);
    await assert.rejects(allow(0, true), /permissions changed/);
    await allow(policy.version, true);
    await approve(second.id);
    // Narrow permissions while the task is queued. No lease or spend is allowed.
    const denied = await allow(2, false);
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    assert.deepEqual(await store.transaction('catalog', db => readPolicy(db, employee.id)), denied);
    assert.equal(await store.claim(token), null);
    const blocked = await store.detail(project);
    assert.equal(blocked.project.budget?.used, 0);
    assert.equal(blocked.project.phase, 'blocked');
    const job = blocked.jobs.find(job => job.status === 'failed')!;
    assert.match(job.error!, /type of work/);
    const retry = () => store.transaction({ project }, db => workflow.retry(db, project, job.id, 0));
    await assert.rejects(retry(), /type of work/);
    await allow(3, true);
    await retry();
    const item = await store.claim(token);
    assert.ok(item && item.job.mode === 'implement');
    assert.equal(item.job.input.employee?.id, employee.id);
    assert.equal(item.job.input.task?.instructions, revised.objective);
    assert.deepEqual(item.job.input.task?.acceptance, direct.acceptance);
    assert.equal(item.job.project.constraints, setup.constraints);
    assert.deepEqual(item.job.expectedManifest, manifest(writer));
    const view = await store.detail(project);
    assert.equal(view.project.budget?.used, 1);
    assert.deepEqual(view.jobs.map(job => job.mode), ['inspect', 'inspect', 'implement']);
    assert.equal(desksFor(view, [])[0].title, 'Sam · Assignee');
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('employee restrictions intersect computer, repository, work type and attempt duration', () => {
  const repo = 'https://github.com/fixture/room';
  const remote = { ...brief, repository: repo };
  const policy = employeePolicy.parse({ version: 2, rules: {
    implement: false, review: true, local: false, repositories: [repo + '.git'], computers: [localRunnerId], minutes: 5,
  } });
  const denied = (setup: typeof brief) => restriction(policy, setup, 'review', localRunnerId);
  assert.equal(denied({ ...remote, repository: 'https://github.com/Fixture/ROOM' }), undefined);
  assert.match(denied(brief)!, /repository/);
  assert.match(denied({ ...remote, repository: repo + '-private' })!, /repository/);
  assert.match(denied({ ...remote, limits: { attempts: 1, minutes: 6 } })!, /time limit/);
  assert.match(restriction(policy, { ...remote, limits: undefined }, 'review', localRunnerId)!, /time limit/);
  assert.match(restriction(policy, remote, 'implement', localRunnerId)!, /type of work/);
  assert.match(restriction(policy, remote, 'review', randomUUID())!, /computer/);
  assert.match(restriction(null, remote, 'review', localRunnerId)!, /unavailable/);
  assert.equal(employeePolicy.safeParse({ ...policy, rules: { ...policy.rules, repositories: [repo + '/issues'] } }).success, false);
});

test('approval history keeps the original roster separate from drafts, live assignments and directory changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-staffing-'));
  let store = await LocalStore.open(root);
  try {
    const employ = (name: string) => store.transaction('catalog', db => hire(db, { name, title: 'Engineer', managerId: null }));
    const original = await employ('Sam'), replacement = await employ('Sam'), reviewer = await employ('Kai');
    const setup = { ...brief, direct: { ...task, employeeId: original.id } };
    const token = await store.setLocalRunner(registration);
    const project = await store.createProject(setup);
    const inspect = async () => {
      const item = await store.claim(token);
      assert.ok(item?.job.mode === 'inspect');
      await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
        item.job.id, item.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
      return store.detail(project);
    };
    const first = await inspect();
    assert.equal(first.previousApproval, undefined);
    const revisionId = first.revisions[0].id;
    const people = (employeeId: string) => [{ employeeId, roleId: 'assignee' }];
    await store.transaction({ project }, db => workflow.approve(db, project, revisionId, people(original.id), undefined,
      { employeeId: reviewer.id, runnerId: localRunnerId, adapter: 'judge' }));
    const live = await store.detail(project);
    assert.equal(live.previousApproval, undefined);
    assert.equal(live.reviewer?.id, reviewer.id);
    await store.transaction({ project }, db => workflow.cancel(db, project));
    await store.transaction('catalog', db => db.query("UPDATE employees SET name='Changed' WHERE id=$1", [original.id]));
    const next = { ...setup, direct: { ...task, employeeId: replacement.id } };
    for (let attempt = 0; attempt < 2; attempt++) {
      await store.transaction({ project }, db => workflow.requestRevision(db, project, 'Replace writer', next));
      assert.equal((await store.detail(project)).previousApproval, undefined);
      await inspect();
    }
    await store.stop();
    store = await LocalStore.open(root);
    const draft = await store.detail(project);
    assert.deepEqual(draft.previousApproval, { revisionId, assignments: live.assignments, reviewer: live.reviewer });
    assert.equal(draft.previousApproval.assignments?.[0].name, 'Sam');
    assert.deepEqual(draft.assignments, []);
    assert.equal(draft.reviewer, undefined);
    assert.equal(desksFor(draft, []).some(desk => desk.id === '$reviewer'), false);
    const exported = await store.transaction({ project }, db => workflow.details(db, project, true));
    assert.equal(exported.previousApproval, undefined);
    await store.transaction({ project }, db => workflow.approve(db, project, draft.revisions[0].id, people(replacement.id)));
    const approved = await store.detail(project);
    assert.equal(approved.previousApproval, undefined);
    assert.equal(approved.assignments?.[0].id, replacement.id);
    assert.equal(approved.reviewer, undefined);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
