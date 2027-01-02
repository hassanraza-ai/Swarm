import { manifest } from '../src/runner/config.js';
import { changeBook, searchBook } from '../src/server/runbooks.js';
import { changeSharing, readSharing, sharingChange } from '../src/server/wiki-grants.js';
import { wikiSearch } from '../src/server/knowledge.js';
import { staffUsage } from '../src/shared/staff-usage.js';
import { agentModes } from '../src/shared/protocol.js';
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
import { claim, approve, complete, identifyRunner, raiseBudget } from '../src/server/workflow.js';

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
    const spend = staffUsage(await store.allocations());
    assert.equal(spend.used, 2);
    assert.equal(spend.projects.length, 2);
    assert.equal(spend.employees.length, 2);
    assert.deepEqual(spend.departments.map(d => [d.id, d.used]), [[null, 2]]);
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

test('director review waits for the shared run budget after roster retirement and package restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-delegation-'));
  let store = await LocalStore.open(root);
  try {
    const add = (name: string) => store.transaction('catalog', db => hire(db, { name, title: name, managerId: null }));
    const director = await add('Director'), writer = await add('Writer'), helper = await add('Unassigned');
    const roster = { name: 'Docs', director: director.id, members: [director.id, writer.id, helper.id] };
    const group = await store.transaction('catalog', db => changeDepartment(db, { type: 'create', roster }));
    const registration = { name: 'PC', publisher: true, timed: true as const, slots: 2,
      adapters: [{ name: 'demo', manifest: manifest({ name: 'demo', builtin: 'reference' }), modes: [...agentModes] }] };
    const token = await store.setLocalRunner(registration);
    const agent = { runnerId: localRunnerId, adapter: 'demo' };
    const limits = { attempts: 1, minutes: 2 };
    const project = await store.createProject({ name: 'Doc', branch: 'main', repository: 'local', objective: 'Write',
      constraints: '', runnerIds: [localRunnerId], publisherId: localRunnerId, lead: agent, limits });
    const revision = randomUUID();
    const plan = { summary: 'Plan', teams: [{ id: 'dev', name: 'Developers', mission: 'Write' }],
      roles: [{ id: 'writer', title: 'Author', team: 'dev', agent }],
      tasks: [{ id: 'write', title: 'Write', instructions: 'Write', role: 'writer', dependsOn: [], acceptance: ['Check'] }],
      checks: [{ executable: 'npm', args: ['test'] }] };
    await store.transaction({ project }, async db => {
      await db.query("UPDATE projects SET phase='review',base=$1", ['a'.repeat(40)]);
      await db.query("UPDATE jobs SET status='done'");
      await db.query('INSERT INTO revisions(id,project_id,generation,number,plan) VALUES($1,$2,1,1,$3)', [revision, project, plan]);
    });
    const start = (employeeId: string) => store.transaction({ project }, db => approve(db, project, revision,
      [{ roleId: 'writer', employeeId }], undefined, { ...agent, employeeId: director.id }, { ...group, ...limits }));
    await assert.rejects(start(randomUUID()), /department member/);
    const pause = (paused: boolean) => store.transaction('catalog', db => manageEmployee(db, director.id, { type: 'pause', paused }));
    await pause(true);
    await assert.rejects(start(writer.id), /available reviewer/);
    assert.equal((await store.detail(project)).revisions[0].department, undefined);
    await pause(false);
    await start(writer.id);
    const runbook = 'department-' + group.id;
    const proposal = { action: 'create' as const, generation: 1, title: 'Group standard', body: 'Department only',
      source: 'Record', expiresAt: new Date(Date.now() + 3600000).toISOString() };
    const page = await store.transaction('catalog', db => changeBook(db, runbook, 'Owner', proposal));
    await store.transaction('catalog', db => changeBook(db, runbook, 'Owner',
      { action: 'verify', generation: 1, revision: 1, ...page }));
    const sharing = () => store.transaction({ project }, db => readSharing(db, project, true));
    const [recipient] = (await sharing()).recipients;
    assert.equal(recipient.department, runbook);
    await store.transaction({ project }, db => changeSharing(db, project, true, sharingChange.parse({
      action: 'share', job: recipient.job, scope: recipient.scope, revision: 2, page: page.id, runbook, confirm: true })));
    assert.equal((await sharing()).recipients[0].pending?.active, true);
    await assert.rejects(store.transaction({ project }, async db => {
      const lease = await claim(db, await identifyRunner(db, token), 1, undefined, true);
      assert.equal(lease?.job.input.knowledge?.body, proposal.body);
      throw new Error('test rollback');
    }), /test rollback/);
    await store.transaction('catalog', db => changeDepartment(db, { type: 'archive', ...group }));
    assert.equal((await sharing()).recipients[0].pending?.active, false);
    await assert.rejects(store.transaction('catalog', db => changeBook(db, runbook, 'Owner', proposal)), /archived/);
    const old = await store.transaction('catalog', db => searchBook(db, runbook, wikiSearch.parse({ includeUnverified: true })));
    assert.equal(old.pages[0].status, 'outdated');
    await store.transaction('catalog', db => changeBook(db, runbook, 'Owner',
      { action: 'delete', generation: 2, revision: 2, ...page }));
    const task = await store.claim(token);
    assert.ok(task && task.job.mode === 'implement');
    assert.equal(task.job.input.knowledge, undefined);
    await store.transaction({ project }, async db => complete(db, await identifyRunner(db, token), task.job.id,
      task.lease, { ok: true, result: { task: 'write', ref: 'swarm/' + project + '/1/write/1', sha: 'b'.repeat(40),
        summary: 'Done', checks: ['Check'] } }));
    await store.stop();
    store = await LocalStore.open(root);
    const next = await store.setLocalRunner(registration);
    const view = await store.detail(project);
    assert.deepEqual(view.project.budget, { ...limits, used: 1, held: 1 });
    const receipt = { ...group, ...limits, name: roster.name, director: director.id, directorName: director.name };
    assert.deepEqual(view.revisions[0].department, receipt);
    const copy = await readFile(join(view.project.packagePath!, 'project.json'), 'utf8');
    assert.deepEqual(JSON.parse(copy).revisions[0].department, receipt);
    assert.ok(!copy.includes(helper.id) && !copy.includes(helper.name));
    assert.equal(await store.claim(next), null);
    await store.transaction({ project }, db => raiseBudget(db, project, { generation: 1, previous: 1, attempts: 2 }));
    const review = await store.claim(next);
    assert.ok(review && review.job.mode === 'review');
    assert.equal(review.job.input.employee?.id, director.id);
    const live = await store.detail(project);
    assert.equal(live.project.budget?.used, 2);
    assert.deepEqual(live.revisions[0].department, receipt);
    const spend = staffUsage(await store.allocations());
    assert.equal(spend.used, 2);
    assert.deepEqual(spend.departments, [{ id: group.id, name: 'Docs', used: 2, repeats: 0 }]);
    assert.deepEqual(new Set(spend.employees.map(e => e.id)), new Set([writer.id, director.id]));
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
