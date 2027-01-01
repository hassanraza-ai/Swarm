import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { departmentWork } from '../src/shared/departments.js';
import { changeDepartment, departmentChange, departments } from '../src/server/departments.js';
import { directory, hire, manageEmployee } from '../src/server/employees.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { approve, complete, identifyRunner } from '../src/server/workflow.js';

test('department membership requires a distinct roster including its director and accepts no authorization fields', () => {
  const director = randomUUID();
  const valid = { name: 'QA', director, members: [director] };
  const parse = (patch: object) => departmentChange.safeParse({ type: 'create', roster: { ...valid, ...patch } });
  assert.equal(parse({}).success, true);
  for (const patch of [{ name: ' ' }, { members: [] }, { members: [director, director] }, { members: [randomUUID()] },
    { manager: director }, { approves: true }, { access: 'all' }, { members: [director, ...Array.from({ length: 100 }, () => randomUUID())] }]) {
    assert.equal(parse(patch).success, false);
  }
});

test('department queues share employee capacity, survive restart and stay outside portable project records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-roster-'));
  let store = await LocalStore.open(root);
  try {
    const employ = (name: string) => store.transaction('catalog', db => hire(db, { name, title: 'Developer', managerId: null }));
    const lead = await employ('Sophia'), shared = await employ('Ali'), outside = await employ('Dan');
    const save = (input: object) => store.transaction('catalog', db => changeDepartment(db, departmentChange.parse(input)));
    const roster = { name: 'Engineering', director: lead.id, members: [lead.id, shared.id] };
    const group = await save({ type: 'create', roster });
    await assert.rejects(save({ type: 'create', roster: { ...roster, name: ' ENGINEERING ' } }), /already/);
    await assert.rejects(save({ type: 'edit', ...group, roster: { ...roster, members: [lead.id, randomUUID()] } }), /current/);
    const peer = await save({ type: 'create', roster: { name: 'Support', director: shared.id, members: [shared.id] } });
    await store.stop();
    store = await LocalStore.open(root);
    const groups = await store.transaction('catalog', departments);
    assert.deepEqual(groups[0], { ...group, ...roster });
    const token = await store.setLocalRunner({ name: 'PC', publisher: true, slots: 3, timed: true,
      adapters: [{ name: 'worker', modes: ['implement'] }] });
    const projects: string[] = [];
    for (const employee of [shared, shared, outside]) {
      projects.push(await store.createProject({ name: 'Project ' + projects.length, branch: 'main', repository: 'local',
        objective: 'Check the docs', constraints: '', runnerIds: [localRunnerId], publisherId: localRunnerId,
        lead: { runnerId: localRunnerId, adapter: 'worker' }, limits: { attempts: 1, minutes: 5 },
        direct: { employeeId: employee.id, acceptance: ['Exists'], check: { executable: 'node', args: ['-v'] } } }));
    }
    for (let i = 0; i < 3; i++) {
      const job = await store.claim(token);
      assert.ok(job && job.job.mode === 'inspect');
      await store.transaction({ project: job.job.project.id }, async db => complete(db, await identifyRunner(db, token),
        job.job.id, job.lease, { ok: true, result: { sha: 'f'.repeat(40) } }));
    }
    for (const project of projects) {
      const { revisions, project: info } = await store.detail(project);
      await store.transaction({ project }, db => approve(db, project, revisions[0].id,
        [{ roleId: 'assignee', employeeId: info.setup.direct!.employeeId }]));
      const exported = await readFile(join(info.packagePath!, 'project.json'), 'utf8');
      assert.ok(!exported.includes(group.id) && !exported.includes(lead.id) && !exported.includes('Engineering'));
      assert.equal(await store.transaction({ project, readOnly: true }, async db =>
        (await db.query("SELECT name FROM sqlite_master WHERE name='departments'")).rowCount), 0);
    }
    await store.transaction('catalog', db => manageEmployee(db, lead.id, { type: 'pause', paused: true }));
    assert.ok(await store.claim(token));
    assert.ok(await store.claim(token));
    assert.equal(await store.claim(token), null);
    const employees = await store.transaction('catalog', directory);
    const board = await store.board();
    assert.equal(board.length, 3);
    for (const department of groups) {
      const workload = departmentWork(department, employees, board);
      assert.equal(workload.rooms, 2);
      assert.equal(workload.active, 1);
      assert.equal(workload.paused, department.id === group.id ? 1 : 0);
      assert.equal(workload.waiting, 1);
      assert.ok(workload.cards.every(card => card.employeeId === shared.id));
    }
    const changed = await save({ type: 'edit', ...group, roster: { ...roster, director: shared.id, members: [shared.id] } });
    await assert.rejects(save({ type: 'archive', ...group }), /changed/);
    await save({ type: 'archive', ...changed });
    assert.deepEqual((await store.transaction('catalog', departments)).map(d => d.id), [peer.id]);
    const events = await store.transaction('catalog', db => db.query('SELECT action FROM employee_history WHERE employee_id=$1', [lead.id]));
    assert.ok(events.rows.some(row => row.action === 'Left department Engineering · Director'));
    assert.deepEqual(await store.board(), board);
    assert.deepEqual(await store.transaction('catalog', directory), employees);
    assert.equal(await store.claim(token), null);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
