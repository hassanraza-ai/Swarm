import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { hire, manageEmployee } from '../src/server/employees.js';
import { savePolicy } from '../src/server/employee-access.js';
import { removeTeam, teams, saveTeam } from '../src/server/teams.js';
import { changePage, searchPages } from '../src/server/knowledge.js';
import { approve, cancel, previewTeam } from '../src/server/workflow.js';
import { standardPolicy } from '../src/shared/employee-policy.js';
import { agentModes } from '../src/shared/protocol.js';
import { teamDraft, teamMapping, type TeamMapping } from '../src/shared/teams.js';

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
    // Reuse real assignments from an approved project that has its own
    // private source, runner credentials, wiki index and approval history.
    const source = await store.createProject({ ...setup, name: 'Source', objective: 'Private source objective' });
    const original = randomUUID();
    const canary = 'wiki' + randomUUID().replaceAll('-', '');
    const leaseMarker = randomUUID();
    const people = [{ employeeId: b.id, roleId: 'csv' }, { employeeId: a.id, roleId: 'test' }];
    await store.transaction({ project: source }, async db => {
      await db.query("UPDATE projects SET phase='review',base=$1", ['b'.repeat(40)]);
      await db.query("UPDATE jobs SET status='done',lease_hash=$1", [leaseMarker]);
      await db.query('INSERT INTO revisions(id,project_id,generation,number,plan) VALUES($1,$2,1,1,$3)', [original, source, plan]);
      const page = await changePage(db, source, 'Owner', { action: 'create', generation: 1,
        title: 'Private procedure', source: 'Source evidence', body: canary, expiresAt: new Date(Date.now() + 86400000).toISOString() });
      await changePage(db, source, 'Owner', { action: 'verify', id: page.id, revision: 1, generation: 1 });
      await approve(db, source, original, people, undefined, { ...agent, employeeId: qa.id });
      await cancel(db, source);
    });
    const lookup = (id: string) => store.transaction({ project: id, readOnly: true }, db =>
      searchPages(db, id, { query: canary, offset: 0, includeUnverified: true }));
    assert.equal((await lookup(source)).pages[0].status, 'verified');
    const roster = await store.detail(source);
    assert.equal(roster.revisions[0].approved, true);
    const members = roster.assignments!.map(person => person.id).sort();
    assert.deepEqual(members, [...draft.members].sort());
    const saved = await store.transaction('catalog', db =>
      saveTeam(db, { name: draft.name, members, reviewerId: roster.reviewer!.id }));
    assert.deepEqual(saved, { ...draft, members, id: saved.id });
    await assert.rejects(store.transaction('catalog', db => saveTeam(db, { ...draft, name: ' CORE ' })), /already/);
    await store.stop();
    store = await LocalStore.open(root);
    const token = await store.setLocalRunner(registration);
    assert.deepEqual(await store.transaction('catalog', teams), [saved]);
    assert.deepEqual((await lookup(project)).pages, []);
    const before = await store.detail(project);
    assert.equal(before.revisions[0].approved, false);
    await assert.rejects(store.transaction({ project }, db => approve(db, project, original, people)), /revision|approval/i);
    const mapping = { templateId: saved.id, revisionId, people };
    const check = (input: TeamMapping = mapping) => store.transaction({ project, readOnly: 'with-catalog' }, db => previewTeam(db, project, input));
    await assert.rejects(check({ ...mapping, revisionId: randomUUID() }), /no longer/);
    const subset = { ...mapping, people: people.slice(1) };
    await assert.rejects(check(subset), /every member/);
    for (const unassigned of [[a.id], [qa.id], [randomUUID()], [b.id, b.id], [a.id, b.id]]) {
      await assert.rejects(check({ ...subset, unassigned }), /every member/);
    }
    await assert.rejects(check({ ...mapping, unassigned: [a.id] }), /every member/);
    await assert.rejects(check({ ...subset, people: [{ ...people[1], employeeId: qa.id }], unassigned: [a.id, b.id] }), /member/);
    const partial = { ...subset, unassigned: [b.id] };
    const preview = await check(teamMapping.parse(partial));
    assert.deepEqual(preview, { revisionId, people: subset.people, reviewerId: qa.id });
    assert.deepEqual(await store.transaction('catalog', teams), [saved]);
    assert.deepEqual(await store.detail(project), before);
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
    await assert.rejects(check(partial), /repository/);
    await allow(a.id, 1, true);
    await allow(qa.id, 0, false);
    await assert.rejects(check(), /review computer/);
    await assert.rejects(check(partial), /review computer/);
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
    const next = await store.claim(token);
    assert.equal(next?.job.mode, 'implement');
    assert.equal(next?.job.project.id, project);
    const exported = await readFile(join(started.project.packagePath!, 'project.json'), 'utf8');
    const destination = JSON.stringify({ saved, started, claim: next?.job, exported });
    for (const privateValue of [source, original, leaseMarker, canary, token, 'Private source objective']) {
      assert.ok(!destination.includes(privateValue), 'Destination must contain only its own project data');
    }
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
