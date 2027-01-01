import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { hire, manageEmployee } from '../src/server/employees.js';
import { savePolicy } from '../src/server/employee-access.js';
import { removeTeam, teams, saveTeam } from '../src/server/teams.js';
import { approve, previewTeam } from '../src/server/workflow.js';
import { standardPolicy } from '../src/shared/employee-policy.js';
import { agentModes } from '../src/shared/protocol.js';
import { teamDraft, teamMapping } from '../src/shared/teams.js';

test('saved teams contain only member identifiers, an optional reviewer and a workspace label', () => {
  const id = randomUUID();
  const draft = { name: 'Delivery', members: [id], reviewerId: null };
  assert.deepEqual(teamDraft.parse(draft), draft);
  for (const field of ['token', 'project', 'approval', 'role', 'repository', 'instructions', 'notes', 'runnerId']) {
    assert.equal(teamDraft.safeParse({ ...draft, [field]: 'secret' }).success, false);
  }
  for (const change of [{ reviewerId: id }, { members: [id, id] }, { members: [] }, { name: ' ' }]) {
    assert.equal(teamDraft.safeParse({ ...draft, ...change }).success, false);
  }
  assert.equal(teamMapping.safeParse({ revisionId: randomUUID(), templateId: id,
    people: [{ roleId: 'developer', employeeId: id, approved: true }] }).success, false);
});

test('a reusable team survives restart but carries no project state or approval into a new room', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-teams-'));
  let store = await LocalStore.open(root);
  try {
    const employee = (name: string) => store.transaction('catalog',
      db => hire(db, { name, managerId: null, title: 'Developer' }));
    const a = await employee('Sam'), b = await employee('Mia'), qa = await employee('Kai');
    const draft = { name: 'Core', members: [a.id, b.id], reviewerId: qa.id };
    const registration = { name: 'Local', timed: true as const, slots: 1, publisher: true,
      adapters: [{ name: 'demo', modes: [...agentModes] }] };
    await store.setLocalRunner(registration);
    const agent = { runnerId: localRunnerId, adapter: 'demo' };
    const setup = { lead: agent, branch: 'main', repository: 'local', name: 'Destination', objective: 'Build export',
      constraints: '', runnerIds: [localRunnerId], publisherId: localRunnerId, limits: { attempts: 8, minutes: 5 } };
    const project = await store.createProject(setup);
    const revisionId = randomUUID();
    const plan = { summary: 'Export', teams: [{ id: 'dev', name: 'Delivery', mission: 'Ship CSV' }],
      roles: ['csv', 'test'].map(id => ({ id, title: id, team: 'dev', agent })),
      tasks: ['csv', 'test'].map(role => ({ id: role, title: role, instructions: 'Build', role, dependsOn: [], acceptance: ['Valid'] })),
      checks: [{ executable: 'npm', args: ['test'] }] };
    await store.transaction({ project }, async db => {
      await db.query("UPDATE projects SET phase='review',base=$1", ['f'.repeat(40)]);
      await db.query("UPDATE jobs SET status='done'");
      await db.query('INSERT INTO revisions(id,project_id,generation,number,plan) VALUES($1,$2,1,1,$3)', [revisionId, project, plan]);
    });
    const saved = await store.transaction('catalog', db => saveTeam(db, draft));
    await assert.rejects(store.transaction('catalog', db => saveTeam(db, { ...draft, name: ' CORE ' })), /already/);
    await store.stop();
    store = await LocalStore.open(root);
    const token = await store.setLocalRunner(registration);
    assert.deepEqual(await store.transaction('catalog', teams), [{ ...draft, id: saved.id }]);
    const before = await store.detail(project);
    const people = [{ employeeId: b.id, roleId: 'csv' }, { employeeId: a.id, roleId: 'test' }];
    const mapping = { templateId: saved.id, revisionId, people };
    const check = (input = mapping) => store.transaction({ project, readOnly: 'with-catalog' }, db => previewTeam(db, project, input));
    await assert.rejects(check({ ...mapping, revisionId: randomUUID() }), /no longer/);
    await assert.rejects(check({ ...mapping, people: people.slice(1) }), /every member/);
    for (const change of [{ employeeId: qa.id }, { roleId: 'unknown' }, { roleId: 'csv' }]) {
      await assert.rejects(check({ ...mapping, people: [people[0], { ...people[1], ...change }] }), /member|role/);
    }
    const pause = (paused: boolean) => store.transaction('catalog', db => manageEmployee(db, b.id, { type: 'pause', paused }));
    await pause(true);
    await assert.rejects(check(), /unavailable/);
    await pause(false);
    const allow = (id: string, version: number, local: boolean) => store.transaction('catalog', db => savePolicy(db, id,
      { version, rules: { ...standardPolicy.rules, local } }));
    await allow(a.id, 0, false);
    await assert.rejects(check(), /repository/);
    await allow(a.id, 1, true);
    await allow(qa.id, 0, false);
    await assert.rejects(check(), /review computer/);
    await allow(qa.id, 1, true);
    assert.deepEqual(await check(), { revisionId, people, reviewerId: qa.id });
    assert.deepEqual(await store.detail(project), before);
    assert.equal(await store.claim(token), null);
    const start = () => store.transaction({ project }, db => approve(db, project, revisionId, people, undefined,
      { ...agent, employeeId: qa.id }));
    await pause(true);
    await assert.rejects(start(), /Resume/);
    assert.equal((await store.detail(project)).reviewer, undefined);
    await pause(false);
    await start();
    await assert.rejects(check(), /no longer/);
    await store.transaction('catalog', db => removeTeam(db, saved.id));
    assert.deepEqual(await store.transaction('catalog', teams), []);
    const started = await store.detail(project);
    assert.equal(started.assignments?.length, 2);
    assert.equal(started.reviewer?.id, qa.id);
    assert.ok(!JSON.stringify(started).includes(saved.id));
    assert.equal((await store.claim(token))?.job.mode, 'implement');
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
