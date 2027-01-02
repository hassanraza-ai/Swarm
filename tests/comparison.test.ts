import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { manifest } from '../src/runner/config.js';
import { changePage } from '../src/server/knowledge.js';
import { changeSharing, readSharing } from '../src/server/wiki-grants.js';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { hire } from '../src/server/employees.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import * as workflow from '../src/server/workflow.js';
import { comparisonHold, directStaffing } from '../src/shared/comparison.js';
import { projectSetup, type ProjectSetup, type Registration } from '../src/shared/protocol.js';

const processManifest = manifest({ name: 'offline', command: process.execPath, args: [], modes: ['implement', 'review'] });
const registration: Registration = {
  name: 'Computer', slots: 2, publisher: true, timed: true,
  adapters: [{ name: 'first', modes: ['implement'], manifest: processManifest }, { name: 'second', modes: ['implement'], manifest: processManifest },
    { name: 'judge', modes: ['review'], manifest: processManifest }],
};
const agent = (adapter: string) => ({ runnerId: localRunnerId, adapter });
const base = 'e'.repeat(40);
type Run = <T>(work: (db: Database) => Promise<T>) => Promise<T>;

async function scenario(run: Run, token: string, create: (setup: ProjectSetup) => Promise<string>,
  outcome: 'a' | 'b' | 'both' | 'neither', restart?: () => Promise<string>) {
  const employ = (name: string) => run(db => hire(db, { name, title: 'Engineer', managerId: null }));
  const a = await employ('Alex'), b = await employ('Taylor'), qa = await employ('Quinn');
  const evaluator = { ...agent('judge'), employeeId: qa.id };
  const direct = { employeeId: a.id, compare: { employeeId: b.id, agent: agent('second') },
    acceptance: ['Runs offline', 'All rows'], check: { executable: 'npm', args: ['test'] } };
  const setup = projectSetup.parse({ name: 'CSV', objective: 'Export rows', constraints: '', branch: 'main',
    repository: restart ? 'local' : 'https://github.com/fixture/compare', lead: agent('first'),
    runnerIds: [localRunnerId], publisherId: localRunnerId, direct, limits: { attempts: 4, minutes: 2 } });
  const id = await create(setup);
  const runner = (db: Database) => workflow.identifyRunner(db, token);
  const claim = () => run(async db => workflow.claim(db, await runner(db), undefined, undefined, !!restart));
  const next = async (mode: string) => {
    const item = await claim();
    assert.ok(item);
    assert.equal(item.job.mode, mode);
    assert.equal(item.job.project.id, id);
    return item;
  };
  const finish = (item: Awaited<ReturnType<typeof next>>, result: unknown) =>
    run(async db => workflow.complete(db, await runner(db), item.job.id, item.lease, { ok: true, result }));
  const view = () => run(db => workflow.details(db, id));
  await finish(await next('inspect'), { sha: base });
  const revision = (await view()).revisions[0];
  if (!restart) {
    // A blocked room makes the shared board query all blockers. This proposal
    // must stay in review without inheriting another room's comparison hold.
    await run(async db => {
      await db.query("INSERT INTO projects(id,setup,phase) VALUES($1,$2,'blocked')", [randomUUID(), setup]);
      assert.equal((await workflow.projects(db)).find(room => room.id === id)?.blocker, undefined);
    });
  }
  assert.deepEqual(revision.plan.tasks.map(t => t.acceptance), [direct.acceptance, direct.acceptance]);
  const people = directStaffing(direct);
  await assert.rejects(run(db => workflow.approve(db, id, revision.id, people)), /independent evaluator/);
  await assert.rejects(run(db => workflow.approve(db, id, revision.id, people.slice(0, 1), undefined, evaluator)), /original assignee/);
  await assert.rejects(run(db => workflow.approve(db, id, revision.id, people, undefined,
    { ...evaluator, employeeId: b.id })), /cannot implement/);
  assert.equal(await claim(), null);
  await run(db => workflow.postOwnerMessage(db, id, { text: 'Unrelated room note', replyTo: null }));
  await run(db => workflow.approve(db, id, revision.id, people, undefined, evaluator));
  await assert.rejects(run(db => workflow.meeting(db, id, {
    type: 'start', revisionId: revision.id, previous: 0, roles: ['assignee'], agenda: 'Discuss work',
    artifact: 'Summary', rounds: 1, minutes: 5,
  })), /Meetings are unavailable/);
  assert.ok((await view()).events.some(e => e.message.includes('without automatic repairs')));
  const privateNote = 'Private to candidate A ' + randomUUID();
  await run(async db => {
    const page = await changePage(db, id, 'Owner', { action: 'create', generation: 1, title: 'Reference',
      source: 'Guide', body: privateNote, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    await changePage(db, id, 'Owner', { action: 'verify', generation: 1, id: page.id, revision: 1 });
    const recipient = (await readSharing(db, id, !!restart)).recipients.find(person => person.employeeId === a.id);
    assert.ok(recipient);
    await changeSharing(db, id, !!restart, { action: 'share', job: recipient.job, scope: recipient.scope,
      page: page.id, revision: 2, confirm: true });
  });
  const workers = await Promise.all([next('implement'), next('implement')]);
  assert.equal(new Set(workers.map(w => w.job.input.employee?.id)).size, 2);
  assert.equal(await claim(), null);
  for (const item of workers.reverse()) {
    const job = item.job;
    assert.equal(job.project.base, base);
    assert.equal(job.input.knowledge?.body, job.input.employee?.id === a.id ? privateNote : undefined);
    assert.equal(job.liveDiscussion, undefined);
    assert.equal(job.input.discussion, undefined);
    assert.deepEqual(job.input.commits, []);
    assert.deepEqual(job.input.plan?.tasks, [job.input.task]);
    assert.equal(job.input.plan?.roles.length, 1);
    await assert.rejects(run(async db => workflow.readAgentDiscussion(db, await runner(db), job.id, item.lease)), /isolated/);
    await assert.rejects(run(async db => workflow.postAgentMessage(db, await runner(db), job.id, item.lease,
      { text: 'Hint', replyTo: null })), /isolated/);
    const task = job.input.task!.id;
    await finish(item, { task, sha: task.slice(-1).repeat(40), summary: 'Ready', checks: [],
      ref: 'swarm/' + id + '/1/' + task + '/1' });
  }
  for (let index = 0; index < 2; index++) {
    const item = await next('review');
    const { input } = item.job;
    assert.equal(input.employee?.id, qa.id);
    assert.equal(input.knowledge, undefined);
    assert.equal(input.discussion, undefined);
    assert.equal(input.submission?.task, input.task?.id);
    assert.equal(await claim(), null);
    const sha = input.submission!.sha;
    const yes = { passed: true, evidence: 'Offline run passed' };
    const pass = outcome === 'both' || outcome === sha[0];
    const criteria = [yes, { passed: pass, evidence: pass ? 'Rows match' : 'Missing row' }];
    await assert.rejects(finish(item, { sha, criteria: [yes] }), /every acceptance/);
    await assert.rejects(finish(item, { sha: base, criteria }), /does not match/);
    await finish(item, { sha, criteria });
    if (!index) {
      assert.equal((await view()).jobs.some(j => j.mode === 'deliver'), false);
      if (restart) token = await restart();
    }
  }
  const final = await view();
  assert.ok(!JSON.stringify(final).includes(privateNote));
  assert.equal(final.project.budget?.used, 4);
  assert.equal(final.jobs.filter(job => job.mode === 'implement').length, 2);
  if (outcome === 'a' || outcome === 'b') {
    const delivery = await next('deliver');
    assert.equal(delivery.job.input.reviewedBase, base);
    assert.deepEqual(delivery.job.input.commits.map(c => c.sha), [outcome.repeat(40)]);
    assert.deepEqual(delivery.job.input.plan?.tasks.map(t => t.id), ['candidate-' + outcome]);
    assert.deepEqual(delivery.job.input.plan?.checks, [direct.check]);
    assert.equal(await claim(), null);
    const receipt = { sha: 'f'.repeat(40), base, checks: ['npm test'], branch: 'swarm/' + id + '/1/integration',
      url: restart ? null : setup.repository + '/pull/1' };
    const pending = await view();
    await assert.rejects(finish(delivery, { ...receipt, branch: undefined }), /integration branch/);
    await assert.rejects(finish(delivery, { ...receipt, branch: 'swarm/' + id + '/2/integration' }), /integration branch/);
    await assert.rejects(finish(delivery, { ...receipt, checks: ['node --version'] }), /checks do not match/);
    await assert.rejects(finish(delivery, { ...receipt, checks: ['npm test', 'npm test'] }), /checks do not match/);
    const unchanged = await view();
    assert.equal(unchanged.project.phase, 'verifying');
    assert.equal(unchanged.project.delivery, null);
    assert.deepEqual(unchanged.events, pending.events);
    await finish(delivery, receipt);
    assert.deepEqual((await view()).project.delivery, receipt);
  } else {
    assert.equal(final.project.phase, 'blocked');
    assert.match(final.events[0].message, /Comparison needs a decision/);
    const rooms = await run(db => workflow.projects(db));
    assert.equal(rooms.find(room => room.id === id)?.blocker?.label, comparisonHold);
    assert.equal(final.jobs.some(j => j.mode === 'deliver'), false);
    assert.equal(await claim(), null);
    await run(db => workflow.requestRevision(db, id, 'Resolve the comparison', setup));
    assert.equal((await next('inspect')).job.project.generation, 2);
  }
}

for (const outcome of ['a', 'both', 'neither'] as const) {
  test('local comparison survives restart with outcome ' + outcome, async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarm-compare-'));
    let store = await LocalStore.open(root);
    let project = '';
    try {
      const token = await store.setLocalRunner(registration);
      const run: Run = work => store.transaction(project ? { project } : 'catalog', work);
      await scenario(run, token, async setup => {
        const direct = setup.direct!;
        await assert.rejects(store.createProject({ ...setup, limits: { attempts: 3, minutes: 1 } }), /four attempts/);
        await assert.rejects(store.createProject({ ...setup, direct: { ...direct, employeeId: direct.compare!.employeeId } }), /different active/);
        project = await store.createProject(setup);
        return project;
      }, outcome, async () => {
        await store.stop();
        store = await LocalStore.open(root);
        return store.setLocalRunner(registration);
      });
    } finally {
      await store.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('PostgreSQL comparison publishes only the second passing candidate', { skip: !connectionString }, async () => {
  const schema = 'compare_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const token = workflow.token();
    await pool.query('INSERT INTO runners(id,registration,token_hash) VALUES($1,$2,$3)',
      [localRunnerId, registration, workflow.hash(token)]);
    const run: Run = work => transaction(pool, work);
    await scenario(run, token, setup => run(db => workflow.createProject(db, setup)), 'b');
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
