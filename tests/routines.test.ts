import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { hire, manageEmployee } from '../src/server/employees.js';
import { maintainProjects, prepareSharedRoutines } from '../src/server/maintenance.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { advanceRoutine, changeRoutine, dueProjects, readRoutine, routineChange } from '../src/server/routines.js';
import * as workflow from '../src/server/workflow.js';
import type { Registration } from '../src/shared/protocol.js';

const start = Date.UTC(2027, 0, 1);
const day = 86400000;
const schedule = { action: 'schedule', version: null, generation: 1, remaining: 2,
  due: new Date(start + day).toISOString(), days: 7, confirm: true } as const;
const pc: Registration = { name: 'Desk', slots: 1, timed: true, publisher: true,
  adapters: [{ name: 'offline', modes: ['implement'] }] };

async function setup(db: Database) {
  const employee = await hire(db, { name: 'Sam', title: 'Analyst', managerId: null });
  return { name: 'Weekly report', objective: 'Summarize new issues', constraints: '', repository: 'local', branch: 'main',
    lead: { runnerId: localRunnerId, adapter: 'offline' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    limits: { attempts: 2, minutes: 5 }, direct: { employeeId: employee.id, acceptance: ['Summary present'],
      check: { executable: 'npm', args: ['test'] } } };
}

// Set the input state only. All schedule writes, claims and approval checks use coordinator code.
async function delivered(db: Database, project: string, applied = true) {
  await db.query("UPDATE jobs SET status='done' WHERE project_id=$1", [project]);
  await db.query("UPDATE projects SET phase='delivered',delivery=$2 WHERE id=$1", [project,
    { sha: 'a'.repeat(40), base: 'b'.repeat(40), url: null, applied, checks: ['npm test'] }]);
}

test('recurring direct proposals respect holds, coalesce missed dates and never inherit approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-repeats-'));
  let store = await LocalStore.open(root);
  try {
    await store.setLocalRunner(pc);
    const brief = await store.transaction('catalog', setup);
    const project = await store.createProject(brief);
    const read = () => store.transaction({ project, readOnly: 'with-catalog' }, db => readRoutine(db, project, true));
    const save = (input: object) => store.transaction({ project }, db =>
      changeRoutine(db, project, true, routineChange.parse(input), start));
    assert.deepEqual((await store.retirement(brief.direct.employeeId)).responsibilities,
      [{ id: project, name: brief.name, kind: 'project' }]);
    await assert.rejects(save(schedule), /Finish/);
    await store.transaction({ project }, db => delivered(db, project, false));
    await assert.rejects(save(schedule), /Finish/);
    await store.transaction({ project }, db => delivered(db, project));
    for (const change of [{ confirm: false }, { remaining: 31 }, { days: 2 }, { autoApprove: true },
      { due: new Date(start).toISOString() }, { due: new Date(start + 367 * day).toISOString() }]) {
      await assert.rejects(save({ ...schedule, ...change }));
    }
    const employeeId = brief.direct.employeeId;
    const beforeSchedule = await store.retirement(employeeId);
    assert.deepEqual(beforeSchedule.responsibilities, []);
    const initial = await save(schedule);
    const scheduled = await store.retirement(employeeId);
    assert.deepEqual(scheduled.responsibilities, [{ id: project, name: brief.name, kind: 'schedule' }]);
    await assert.rejects(store.retirement(employeeId, { retired: true, confirm: true, preview: beforeSchedule.preview }), /changed/);
    await assert.rejects(store.retirement(employeeId, { retired: true, confirm: true, preview: scheduled.preview }), /Resolve/);
    await assert.rejects(save(schedule), /changed/);
    await store.prepareRoutines(start);
    assert.deepEqual(await read(), initial);
    await store.stop();
    store = await LocalStore.open(root);
    const token = await store.setLocalRunner(pc);
    assert.deepEqual(await read(), initial);
    const later = start + 19 * day;
    const pause = (paused: boolean) => store.transaction('catalog', db =>
      manageEmployee(db, brief.direct.employeeId, { type: 'pause', paused }));
    await pause(true);
    await store.prepareRoutines(later);
    await pause(false);
    await store.changeRunner(localRunnerId, { paused: true, version: 0 });
    await store.prepareRoutines(later);
    await store.changeRunner(localRunnerId, { paused: false, version: 1 });
    await store.company({ paused: true, version: 0 });
    await store.prepareRoutines(later);
    assert.deepEqual(await read(), initial);
    await store.company({ paused: false, version: 1 });
    await Promise.all([store.prepareRoutines(later), store.prepareRoutines(later)]);
    const ready = await read();
    assert.equal(ready.generation, 2);
    assert.equal(ready.routine?.remaining, 1);
    assert.equal(ready.routine?.due, new Date(start + 22 * day).toISOString());
    await assert.rejects(save({ action: 'stop', generation: 2, version: initial.routine!.version }), /changed/);
    const claim = await store.claim(token);
    assert.ok(claim?.job.mode === 'inspect');
    await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      claim.job.id, claim.lease, { ok: true, result: { sha: 'c'.repeat(40) } }));
    await store.prepareRoutines(start + 22 * day);
    assert.deepEqual(await read(), ready);
    const review = await store.detail(project);
    assert.equal(review.project.phase, 'review');
    assert.equal(review.revisions[0].approved, false);
    assert.equal(review.project.budget?.used, 0);
    assert.equal(await store.claim(token), null);
    await store.transaction({ project }, db => delivered(db, project));
    await store.prepareRoutines(start + 22 * day);
    assert.equal((await read()).routine?.state, 'finished');
    await store.prepareRoutines(start + 50 * day);
    assert.equal((await read()).generation, 3);
    await store.transaction({ project }, db => delivered(db, project));
    const activated = await save({ ...schedule, generation: 3, version: (await read()).routine!.version });
    const stop = { action: 'stop', generation: 3, version: activated.routine!.version };
    await save(stop);
    await assert.rejects(save(stop), /changed/);
    await store.prepareRoutines(later);
    assert.equal((await read()).generation, 3);
    const path = (await store.detail(project)).project.packagePath!;
    await save({ ...schedule, generation: 3, version: (await read()).routine!.version });
    await store.transaction({ project }, db => db.query('UPDATE projects SET setup=$2 WHERE id=$1',
      [project, { ...brief, limits: { attempts: 5, minutes: 5 } }]));
    await store.prepareRoutines(later);
    assert.equal((await read()).routine?.state, 'changed');
    assert.equal((await read()).generation, 3);
    await save({ ...schedule, generation: 3, version: (await read()).routine!.version });
    await store.stop();
    store = await LocalStore.open(join(root, 'other'));
    await store.openProject(path);
    assert.equal((await read()).routine, undefined);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed package write cannot starve later proposals or lease recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-maintenance-'));
  const store = await LocalStore.open(root);
  try {
    const token = await store.setLocalRunner({ ...pc, slots: 2 });
    const brief = await store.transaction('catalog', setup);
    const first = await store.createProject(brief);
    const second = await store.createProject({ ...brief, name: 'Second report' });
    const rooms = [first, second];
    const inspect = (project: string) => store.transaction({ project, readOnly: true }, async db =>
      (await db.query("SELECT status,losses FROM jobs WHERE mode='inspect' ORDER BY generation")).rows);
    const write = (project: string, sql: string) => store.transaction({ project }, db => db.query(sql));
    // Fail during the final event write, after the job or generation has
    // changed. The entire first transaction must still roll back.
    const fail = () => write(first, `CREATE TRIGGER fixture_failure BEFORE INSERT ON events
      BEGIN SELECT RAISE(ABORT, 'private fixture detail'); END`);
    const repair = () => write(first, 'DROP TRIGGER fixture_failure');
    const failure = { message: '1 project check failed.' };
    assert.ok(await store.claim(token));
    assert.ok(await store.claim(token));
    for (const project of rooms) await write(project, "UPDATE jobs SET lease_until='2000-01-01T00:00:00.000Z'");
    await fail();
    for (let tick = 0; tick < 2; tick++) {
      await assert.rejects(store.sweep(), failure);
      assert.deepEqual(await inspect(first), [{ status: 'running', losses: 0 }]);
      assert.deepEqual(await inspect(second), [{ status: 'queued', losses: 1 }]);
    }
    await repair();
    await store.sweep();
    assert.deepEqual(await inspect(first), [{ status: 'queued', losses: 1 }]);

    for (const [index, project] of rooms.entries()) {
      await store.transaction({ project }, async db => {
        await delivered(db, project);
        await changeRoutine(db, project, true, { ...schedule, due: new Date(start + day + index).toISOString() }, start);
      });
    }
    const state = (project: string) => store.transaction({ project, readOnly: 'with-catalog' }, async db => {
      const view = await readRoutine(db, project, true);
      return [view.generation, view.routine?.remaining];
    });
    const tick = () => store.prepareRoutines(start + 2 * day);
    await fail();
    for (let i = 0; i < 2; i++) {
      await assert.rejects(tick(), failure);
      assert.deepEqual(await state(first), [1, 2]);
      assert.deepEqual(await state(second), [2, 1]);
    }
    await repair();
    await tick();
    for (const project of rooms) {
      assert.deepEqual(await state(project), [2, 1]);
      assert.equal((await inspect(project)).length, 2);
    }
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('maintenance stops between projects on shutdown even after a partial failure', async () => {
  const controller = new AbortController();
  const seen: string[] = [];
  await assert.rejects(maintainProjects(['first', 'second', 'third'], controller.signal, async project => {
    seen.push(project);
    if (project === 'first') throw Error('private driver error');
    controller.abort();
  }), { message: '1 project check failed.' });
  assert.deepEqual(seen, ['first', 'second']);
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('two coordinators prepare one proposal per occurrence and a revoked runner stops future scheduling',
  { skip: !connectionString }, async () => {
    const schema = 'routines_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      await migrate(pool);
      const project = randomUUID();
      await transaction(pool, async db => {
        const brief = await setup(db);
        await db.query('INSERT INTO runners(id,registration,token_hash) VALUES($1,$2,$3)', [localRunnerId, pc, randomUUID()]);
        await db.query("INSERT INTO projects(id,setup,phase) VALUES($1,$2,'planning')", [project, brief]);
        await delivered(db, project);
        await changeRoutine(db, project, false, schedule, start);
      });
      await migrate(pool);
      const tick = (when: number) => transaction(pool, db => advanceRoutine(db, project, false, when));
      assert.deepEqual(await transaction(pool, db => dueProjects(db, start + day)), [project]);
      await Promise.all([tick(start + day), tick(start + day)]);
      assert.deepEqual((await pool.query('SELECT generation,mode FROM jobs')).rows, [{ generation: 2, mode: 'inspect' }]);
      await transaction(pool, db => delivered(db, project));
      await pool.query('UPDATE runners SET revoked=true');
      await tick(start + 8 * day);
      assert.equal((await transaction(pool, db => readRoutine(db, project, false))).routine?.state, 'unavailable');
      assert.equal((await pool.query('SELECT id FROM jobs')).rowCount, 1);
    } finally {
      await pool.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });

test('a rejected PostgreSQL schedule update rolls back only its own generation and retries once repaired',
  { skip: !connectionString }, async () => {
    const schema = 'maintenance_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      await migrate(pool);
      const first = randomUUID(), second = randomUUID();
      await transaction(pool, async db => {
        const brief = await setup(db);
        await db.query('INSERT INTO runners(id,registration,token_hash) VALUES($1,$2,$3)', [localRunnerId, pc, randomUUID()]);
        for (const [index, project] of [first, second].entries()) {
          await db.query("INSERT INTO projects(id,setup,phase) VALUES($1,$2,'planning')", [project, brief]);
          await delivered(db, project);
          await changeRoutine(db, project, false, { ...schedule, days: index ? 7 : 1,
            due: new Date(start + day + index).toISOString() }, start);
        }
      });
      // Fail at the last write in the daily room, after enqueueing inspect.
      await pool.query('ALTER TABLE recurring_work ADD CONSTRAINT fixture_failure CHECK (days <> 1 OR remaining = 2)');
      const tick = () => prepareSharedRoutines(pool, start + 2 * day, new AbortController().signal);
      const jobs = async () => (await pool.query('SELECT project_id, generation, mode FROM jobs ORDER BY project_id')).rows;
      for (let i = 0; i < 2; i++) {
        await assert.rejects(tick(), { message: '1 project check failed.' });
        assert.deepEqual(await jobs(), [{ project_id: second, generation: 2, mode: 'inspect' }]);
        assert.deepEqual(await transaction(pool, db => dueProjects(db, start + 2 * day)), [first]);
      }
      await pool.query('ALTER TABLE recurring_work DROP CONSTRAINT fixture_failure');
      await Promise.all([tick(), tick()]);
      assert.deepEqual(await jobs(), [first, second].sort().map(project_id => ({ project_id, generation: 2, mode: 'inspect' })));
    } finally {
      await pool.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });
