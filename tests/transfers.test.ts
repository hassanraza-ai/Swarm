import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { hire } from '../src/server/employees.js';
import * as workflow from '../src/server/workflow.js';
import { manifest } from '../src/runner/config.js';
import { agentModes, type Registration, type RunnerJob, type TransferSource } from '../src/shared/protocol.js';
import { runUsage } from '../src/server/usage.js';
import { roomCards, summarizeCard, type CardSummary } from '../src/shared/cards.js';
import type { CompanyUsage, ProjectView, RunUsage } from '../src/shared/views.js';

const reference = { name: 'demo', builtin: 'reference' } as const;
const local = { name: 'coder', builtin: 'opencode', model: 'test', port: 8080, maxRequests: 3 } as const;
const computer: Registration = { name: 'Team', timed: true, slots: 4, publisher: true,
  adapters: [{ name: reference.name, manifest: manifest(reference), modes: [...agentModes] }] };
const other: Registration = { ...computer, name: 'Local inference', publisher: false, adapters: [
  { name: local.name, manifest: manifest(local), modes: ['review', 'implement'] },
  { name: 'legacy', modes: ['review'] },
] };

function proposal(runnerId: string) {
  return { summary: 'Review export', teams: [{ id: 'dev', name: 'Dev', mission: 'Deliver' }],
    roles: [{ id: 'writer', team: 'dev', title: 'Writer', agent: { runnerId, adapter: 'demo' } }],
    tasks: [{ id: 'export', title: 'Export table', role: 'writer', instructions: 'Build CSV', dependsOn: [],
      acceptance: ['Correct columns'] }], checks: [{ executable: 'node', args: ['--version'] }] };
}
type Claim = { job: RunnerJob; lease: string };
type Run = <T>(work: (db: Database) => Promise<T>) => Promise<T>;

async function planWork(drive: (mode: string, result: object) => Promise<void>, runnerId: string) {
  await drive('inspect', { sha: 'a'.repeat(40) });
  await drive('delegate', { question: null, investigations: ['architecture', 'implementation', 'verification']
    .map(focus => ({ focus, brief: 'Inspect' })) });
  for (let i = 0; i < 3; i++) await drive('investigate', { summary: 'Inspected', findings: [] });
  const plan = proposal(runnerId);
  await drive('draft', { plan, question: null });
  await drive('critique', { summary: 'Ready', findings: [] });
  await drive('revise', { plan, question: null });
}

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('one reviewer spans five rooms, loses a lease and switches providers without moving approval or budget', {
  skip: !connectionString,
}, async () => {
  const schema = 'transfer_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const origin = 'https://hq.test';
  const server = createApp(pool, { origin, ownerPassword: 'fixture' }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const run: Run = work => transaction(pool, work);
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/v1/';
    let cookie = '';
    async function send(path: string, data: object | undefined, status = 200, headers: Record<string, string> = {}) {
      const res = await fetch(endpoint + path, { method: data ? 'POST' : 'GET', body: JSON.stringify(data),
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers } });
      const result = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(result));
      if (path === 'login') cookie = res.headers.get('set-cookie')!.split(';')[0];
      return result;
    }
    const tokens = new Map<string, string>();
    const enroll = async (registration: Registration) => {
      const { code } = await send('enrollment-codes', {}, 201);
      const { id, token } = await send('runner/enroll', { code, registration }, 201, { Cookie: '' });
      tokens.set(id, token);
      return id as string;
    };
    const auth = (id: string) => ({ Cookie: '', Authorization: 'Bearer ' + tokens.get(id) });
    const claim = (id: string): Promise<Claim | null> => send('runner/claim', {}, 200, auth(id));
    const complete = (id: string, item: Claim, result: object, status = 200) =>
      send('runner/jobs/' + item.job.id + '/complete', { lease: item.lease, ok: true, result }, status, auth(id));
    await send('login', { password: 'fixture' });
    const person = await send('employees', { name: 'Mira', title: 'Reviewer' }, 201);
    const target = await enroll(other);
    const destination = 'runners/' + target + '/control';
    const pause = { version: 0, paused: true };
    await send(destination, undefined, 401, auth(target));
    await send(destination, pause, 401, auth(target));
    const empty = await send(destination, undefined);
    assert.deepEqual(empty.rooms, []);
    await send(destination, { ...pause, preview: 'invalid' }, 422);
    await send(destination, pause);
    // A paused fallback must not block work on the five other computers.
    const rooms = [];
    for (let i = 0; i < 5; i++) {
      const id = await enroll({ ...computer, name: 'PC ' + i });
      if (i === 0) {
        // Even identically empty queues must bind the confirmation to one enrollment.
        await send('runners/' + id + '/control', { ...pause, preview: empty.preview }, 409);
      }
      const lead = { runnerId: id, adapter: 'demo' };
      const { id: project } = await send('projects', { name: 'Room ' + i, repository: 'https://github.com/fixture/room' + i,
        constraints: '', branch: 'main', objective: 'Review CSV', runnerIds: [id, target], publisherId: id,
        lead, limits: { attempts: 9, minutes: 5 } }, 201);
      await send('projects/' + project + '/town-hall', { text: 'Room boundary ' + project }, 201);
      await planWork(async (mode, result) => {
        const item = await claim(id);
        assert.ok(item && item.job.mode === mode);
        await complete(id, item, result);
      }, id);
      const { revisions }: ProjectView = await send('projects/' + project, undefined);
      const room = { project: project as string, revisionId: revisions[0].id, lead };
      await send('projects/' + project + '/approve', { revisionId: room.revisionId, review: { ...lead, employeeId: person.id } });
      // An approved reviewer has obligations before the first submission.
      const reviewScope = await send('employees/' + person.id + '/retirement', undefined);
      assert.equal(reviewScope.responsibilities.length, i + 1);
      await send('employees/' + person.id + '/retirement', {
        retired: true, confirm: true, preview: reviewScope.preview,
      }, 409);
      const item = await claim(id);
      assert.ok(item?.job.mode === 'implement');
      const sha = String(i + 1).repeat(40);
      await complete(id, item, { summary: 'CSV ready', checks: [], task: 'export', sha,
        ref: 'swarm/' + room.project + '/1/export/1' });
      rooms.push({ ...room, id, sha });
    }
    const claims = await Promise.all(rooms.map(room => claim(room.id)));
    const indices = claims.flatMap((item, index) => item ? [index] : []);
    assert.equal(indices.length, 1);
    const [index] = indices;
    const first = rooms[index], lost = claims[index]!;
    assert.equal(lost.job.input.employee?.id, person.id);
    const route = 'projects/' + first.project;
    const path = route + '/transfer';
    // The company board and the room are independently queried. A transfer
    // changes the machine and attempt, never the deep link or reviewer.
    async function checkReview(runnerId: string, attempt: number, state: CardSummary['state']) {
      const board: CardSummary[] = await send('board', undefined);
      const cards = board.filter(card => card.projectId === first.project);
      const detail: ProjectView = await send(route, undefined);
      assert.deepEqual(cards, roomCards(detail).map(card => ({
        ...summarizeCard(card), generation: detail.project.generation,
      })));
      assert.equal(cards.length, 1);
      const card = cards[0];
      assert.equal(card.key, first.revisionId + '/export');
      assert.equal(card.desk, '$reviewer');
      assert.equal(card.employeeId, person.id);
      assert.equal(card.runnerId, runnerId);
      assert.equal(card.attempt, attempt);
      assert.equal(card.state, state);
    }
    await checkReview(first.id, 1, 'running');
    const employeePath = 'employees/' + person.id;
    const impact = employeePath + '/impact';
    const manage = employeePath + '/manage';
    await send(impact, undefined, 401, auth(first.id));
    const active = await send(impact, undefined);
    assert.equal(active.assignments.length, 5);
    assert.equal(active.assignments[0].status, 'running');
    assert.equal(active.assignments[0].id, lost.job.id);
    assert.doesNotMatch(JSON.stringify(active), /Room boundary|Review CSV|manifest|input|fixture|lease|submission/);
    const source = { jobId: lost.job.id, attempt: 1, revisionId: first.revisionId, from: first.lead, status: 'queued' };
    await send(path + '/options', source, 409);
    const sourceControl = 'runners/' + first.id + '/control';
    const before = await send(sourceControl, undefined);
    assert.equal(before.active, 1);
    assert.equal(before.queued, 0);
    assert.equal(before.rooms.length, 1);
    assert.equal(before.rooms[0].id, first.project);
    assert.deepEqual(before.rooms[0].threads, []);
    assert.equal(before.rooms[0].jobs[0].employee, 'Mira');
    assert.ok(!JSON.stringify(before).includes(lost.lease));
    assert.doesNotMatch(JSON.stringify(before), /Room boundary|Review CSV|manifest|input|fixture/);
    await pool.query("UPDATE jobs SET label='Updated review' WHERE id=$1", [lost.job.id]);
    await send(sourceControl, { ...pause, preview: before.preview }, 409);
    const updated = await send(sourceControl, undefined);
    assert.equal(updated.active, before.active);
    assert.equal(updated.paused, false);
    await pool.query("UPDATE jobs SET label='Different room' WHERE status='queued' AND runner_id<>$1", [first.id]);
    await send(sourceControl, { ...pause, preview: updated.preview });
    const draining = await send(sourceControl, undefined);
    await send('runner/jobs/' + lost.job.id + '/heartbeat', { lease: lost.lease }, 409, auth(first.id));
    await complete(first.id, lost, { summary: 'Old result' }, 409);
    await send(sourceControl, { version: 1, paused: false, preview: draining.preview }, 409);
    await pool.query("UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1", [lost.job.id]);
    await run(workflow.reap);
    assert.equal(await claim(first.id), null);
    await send(sourceControl, { version: 1, paused: false, preview: draining.preview }, 409);
    const cleared = await send(sourceControl, undefined);
    assert.equal(cleared.queued, 1);
    await send(sourceControl, { version: 1, paused: false, preview: cleared.preview });
    await send(destination, { version: 1, paused: false });
    await send(path + '/options', source, 401, auth(target));
    await send('projects/' + rooms[(index + 1) % 5].project + '/transfer/options', source, 409);
    const phone = { Origin: 'capacitor://localhost', Cookie: '' };
    const { code } = await send('phones/code', {}, 201);
    const { credential } = await send('phone/connect', { code, name: 'Test phone' }, 201, phone);
    const ownerPhone = { ...phone, Authorization: 'Bearer ' + credential };
    await send('phone/' + employeePath + '/retirement', undefined, 403, ownerPhone);
    await send(employeePath + '/retirement', undefined, 401, auth(first.id));
    const pausedEmployee = { type: 'pause', paused: true };
    await send(manage, { ...pausedEmployee, preview: active.preview }, 409);
    assert.deepEqual(await send('phone/' + impact, undefined, 200, ownerPhone), await send(impact, undefined));
    await send('phone/' + path + '/options', source, 403, { ...phone, Authorization: 'Bearer ' + credential });
    const to = { runnerId: target, adapter: local.name, manifest: manifest(local) };
    const choice = { ...source, version: 0, to, confirmed: true };
    assert.deepEqual(await send(path + '/options', source), { version: 0, destinations: [{ ...to, name: other.name }] });
    const hold = { paused: true, version: 2 };
    await send('phone/' + destination, undefined, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send('phone/' + destination, hold, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send(destination, hold);
    await send(destination, hold, 409);
    assert.deepEqual((await send(path + '/options', source)).destinations, []);
    await send(path, choice, 409);
    await send(destination, { version: 3, paused: false });
    // Remove the selected computer after its preview. Neither the stale preview nor
    // a bearer credential may widen the reviewer's allowed computers.
    const permissions = 'employees/' + person.id + '/permissions';
    const original = await send(permissions, undefined);
    await send(permissions, undefined, 401, auth(target));
    await send('phone/' + permissions, original, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send(permissions, { ...original, rules: { ...original.rules, computers: [randomUUID()] } }, 422);
    const policy = await send(permissions, { ...original, rules: { ...original.rules, computers: rooms.map(room => room.id) } });
    assert.equal(policy.version, 1);
    await send(permissions, original, 409);
    assert.deepEqual(await send(path + '/options', source), { version: 0, destinations: [] });
    await send(path, choice, 409);
    const next = await send(permissions, { version: policy.version, rules: { ...policy.rules,
      computers: [...policy.rules.computers, target], implement: false } });
    assert.deepEqual(await send(permissions, undefined), next);
    await send(path, { ...choice, confirmed: false }, 422);
    await send(path, { ...choice, attempt: 0 }, 409);
    await send(path, { ...choice, to: { ...to, runnerId: rooms[(index + 1) % 5].id } }, 409);
    const changed = structuredClone(other);
    changed.adapters[0].manifest!.opencode!.maxRequests++;
    await send(path, { ...choice, to: { ...to, manifest: changed.adapters[0].manifest } }, 409);
    await pool.query("UPDATE runners SET last_seen=now()-interval '5 minutes' WHERE id=$1", [target]);
    await send(path, choice, 409);
    await pool.query('UPDATE runners SET last_seen=now(),registration=$1 WHERE id=$2', [{ ...other, timed: undefined }, target]);
    await send(path, choice, 409);
    await pool.query('UPDATE runners SET registration=$1 WHERE id=$2', [changed, target]);
    await send(path, choice, 409);
    await pool.query('UPDATE runners SET registration=$1,revoked=true WHERE id=$2', [other, target]);
    await send(path, choice, 409);
    await pool.query('UPDATE runners SET revoked=false WHERE id=$1', [target]);
    const wiki = route + '/wiki', sharing = wiki + '/sharing';
    await send(sharing, undefined, 401, auth(target));
    await send('phone/' + sharing, undefined, 403, { ...phone, Authorization: 'Bearer ' + credential });
    const { id: page } = await send(wiki, { action: 'create', generation: 1, title: 'Reviewer notes',
      body: 'Confidential review marker', source: 'Checklist', expiresAt: new Date(Date.now() + 3600000).toISOString() });
    await send(wiki, { action: 'verify', id: page, revision: 1, generation: 1 });
    const [recipient] = (await send(sharing, undefined)).recipients;
    assert.equal(recipient.submission, first.sha);
    assert.equal(recipient.attempt, 2);
    const access = { job: recipient.job, scope: recipient.scope, action: 'share', page, revision: 2, confirm: true };
    await send(sharing, access, 401, auth(first.id));
    await send('phone/' + sharing, access, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send('projects/' + rooms[(index + 1) % 5].project + '/wiki/sharing', access, 409);
    // A shared reviewer is eligible only for their own workspace pages, and
    // even a policy edit back to the original rules needs fresh verification.
    const employee = 'employee-' + person.id;
    const guide = 'runbooks/' + employee;
    await send(guide + '/search', {}, 401, auth(first.id));
    const stranger = await send('employees', { name: 'Other', title: 'Author' }, 201);
    // A different employee with no obligations can be retired while all
    // five rooms remain live. Restoration must not resume assignments.
    const idle = 'employees/' + stranger.id;
    const lifecycle = idle + '/retirement';
    const retire = { confirm: true, retired: true, preview: (await send(lifecycle, undefined)).preview };
    await send('phone/' + lifecycle, retire, 403, ownerPhone);
    await send(lifecycle, retire);
    await migrate(pool);
    await send(idle + '/manage', { type: 'pause', paused: false }, 409);
    const archived = await send(lifecycle, undefined);
    assert.equal(archived.retired, true);
    await send(lifecycle, { confirm: true, retired: false, preview: archived.preview });
    assert.equal((await send(idle + '/impact', undefined)).paused, true);
    await send(lifecycle, retire, 409);
    const otherBook = 'employee-' + stranger.id;
    const createPage = async (book: string) => {
      const path = 'runbooks/' + book;
      const { generation } = await send(path + '/search', {});
      const { id } = await send(path, { action: 'create', generation, title: 'Private notes',
        body: 'Workspace marker', source: 'Record', expiresAt: new Date(Date.now() + 3600000).toISOString() });
      await send(path, { action: 'verify', id, revision: 1, generation });
      return id;
    };
    const foreign = await createPage(otherBook);
    await send(sharing, { ...access, runbook: otherBook, page: foreign }, 409);
    assert.deepEqual((await send(guide + '/search', {})).pages, []);
    const own = await createPage(employee);
    await send(sharing, { ...access, page: own }, 409);
    await send(sharing, { ...access, runbook: employee, page }, 409);
    const granted = await send(sharing, { ...access, runbook: employee, page: own });
    assert.equal(granted.recipients[0].pending.active, true);
    await send(permissions, await send(permissions, undefined));
    assert.deepEqual((await send(guide + '/search', {})).pages, []);
    assert.equal((await send(guide + '/search', { includeUnverified: true })).pages[0].status, 'outdated');
    const [stale] = (await send(sharing, undefined)).recipients;
    assert.equal(stale.pending.active, false);
    await send(sharing, { ...access, scope: stale.scope, runbook: employee, page: own }, 409);
    access.scope = stale.scope;
    const [shared] = (await send(sharing, access)).recipients;
    assert.equal(shared.pending.active, true);
    await send(sharing, access, 409);
    // Nine slots already spent. A transfer must not refund the lost one.
    const originalQueue = await send(impact, undefined);
    const race = await Promise.all([1, 2].map(() => fetch(endpoint + path, { method: 'POST', body: JSON.stringify(choice),
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' } })));
    assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
    assert.deepEqual(await race.find(result => result.ok)!.json(), { version: 1 });
    await migrate(pool);
    await send(path, choice, 409);
    const moved = { ...source, from: { runnerId: target, adapter: local.name } };
    await send(path, { ...moved, confirmed: true, version: 1, to: { ...first.lead, manifest: manifest(reference) } });
    await send(path, choice, 409);
    // Coming back to the same computer cannot revive a stale preview.
    const roundTrip = await send(impact, undefined);
    assert.equal(roundTrip.assignments.find((item: { id: string }) => item.id === lost.job.id).transfers, 2);
    await send(manage, { ...pausedEmployee, preview: originalQueue.preview }, 409);
    // A round trip to the approved runner cannot restore the original grant.
    const [returned] = (await send(sharing, undefined)).recipients;
    assert.equal(returned.runnerId, first.id);
    assert.equal(returned.pending.active, false);
    await send(sharing, { ...access, scope: shared.scope }, 409);
    await send(path, { ...choice, version: 2 });
    const current: ProjectView = await send(route, undefined);
    await checkReview(target, 1, 'budget');
    const movedQueue = await send(impact, undefined);
    assert.equal(originalQueue.assignments.length, movedQueue.assignments.length);
    assert.notEqual(originalQueue.preview, movedQueue.preview);
    await send(manage, { ...pausedEmployee, preview: originalQueue.preview }, 409);
    await send('phone/' + manage, { ...pausedEmployee, preview: movedQueue.preview }, 200, ownerPhone);
    const held = await send(impact, undefined);
    assert.equal(held.paused, true);
    await send(manage, { type: 'pause', paused: false, preview: held.preview });
    await send(manage, { ...pausedEmployee, preview: movedQueue.preview }, 409);
    assert.equal(current.project.budget?.held, 1);
    assert.equal(current.project.budget?.used, 9);
    assert.equal(current.events.filter(item => item.message.includes('Owner transferred')).length, 3);
    assert.equal(await claim(target), null);
    const verdict = (sha: string) => ({ sha, criteria: [{ passed: true, evidence: 'Columns verified' }] });
    await complete(first.id, lost, verdict(first.sha), 409);
    await send(route + '/budget', { generation: 1, previous: 9, attempts: 10 });
    const retry = await claim(target);
    assert.ok(retry && retry.job.mode === 'review');
    await checkReview(target, 2, 'running');
    assert.equal(retry.job.input.knowledge, undefined);
    assert.equal(retry.job.id, lost.job.id);
    assert.equal(retry.job.attempt, 2);
    assert.equal(retry.job.input.employee?.id, person.id);
    assert.equal(retry.job.input.submission?.sha, first.sha);
    assert.deepEqual(retry.job.expectedManifest, to.manifest);
    assert.equal((await send('board', undefined)).filter((card: {state: string}) => card.state === 'running').length, 1);
    for (const room of rooms) {
      assert.equal(await claim(room.id), null);
      if (room !== first) assert.ok(!JSON.stringify(retry.job).includes(room.project));
    }
    const withReport = (usage: object, status: number, sha = first.sha) => send(
      'runner/jobs/' + retry.job.id + '/complete', { lease: retry.lease, ok: true, result: verdict(sha), usage },
      status, auth(target));
    const reported = { provider: 'opencode', requests: 2, tokens: 125 };
    await withReport({ ...reported, requests: 4 }, 422);
    await withReport({ ...reported, tokens: -1 }, 422);
    await withReport({ ...reported, secret: 'private' }, 422);
    await withReport({ provider: 'claude', estimateUsd: 0.3 }, 422);
    await withReport(reported, 422, 'b'.repeat(40));
    assert.equal((await pool.query('SELECT count(*) FROM attempt_measurements')).rows[0].count, '0');
    await withReport(reported, 200);
    await withReport({ ...reported, tokens: 500 }, 409);
    await migrate(pool);
    assert.equal((await send(route, undefined)).project.budget.used, 10);
    const usage = route + '/usage?generation=1';
    await send(usage, undefined, 401, auth(target));
    await send(route + '/usage?generation=2', undefined, 409);
    await send(usage + '&page=-1', undefined, 422);
    await send(usage + '&page=2', undefined, 404);
    const report: RunUsage = await send(usage, undefined);
    assert.deepEqual(await send('phone/' + usage, undefined, 200,
      { ...phone, Authorization: 'Bearer ' + credential }), report);
    const mobile = { ...phone, Authorization: 'Bearer ' + credential };
    await send('company/usage', undefined, 401, auth(target));
    const finance: CompanyUsage = await send('company/usage', undefined);
    assert.deepEqual(await send('phone/company/usage', undefined, 200, mobile), finance);
    await send('phone/company/usage', {}, 403, mobile);
    await send('company/digest', undefined, 401, auth(target));
    const daily = await send('company/digest', undefined);
    assert.equal(daily.used, 42);
    assert.equal(daily.repeats, 1);
    assert.equal(daily.rooms.length, 5);
    assert.deepEqual(daily.metrics, finance.metrics);
    assert.doesNotMatch(JSON.stringify(daily), /Room boundary|Review CSV|Columns verified|manifest|lease|fixture|adapter|Workspace marker/);
    const handheld = await send('phone/company/digest', undefined, 200, mobile);
    assert.equal(handheld.used, daily.used);
    assert.deepEqual(handheld.metrics, daily.metrics);
    await send('phone/company/digest', {}, 403, mobile);
    assert.equal(finance.used, 42);
    assert.equal(finance.repeats, 1);
    assert.deepEqual(finance.rooms.map(room => room.used), [10, 8, 8, 8, 8]);
    assert.deepEqual(finance.providers.map(row => [row.provider, row.used, row.repeats]),
      [['reference', 41, 0], ['opencode', 1, 1]]);
    assert.equal(finance.employees.find(group => group.employeeId === person.id)?.used, 2);
    assert.doesNotMatch(JSON.stringify(finance), /Room boundary|Review CSV|Columns verified|manifest|lease|input|fixture|adapter/);
    const [paired] = await send('phones', undefined);
    await send('phones/' + paired.id + '/revoke', {});
    await send('phone/' + usage, undefined, 401, { ...phone, Authorization: 'Bearer ' + credential });
    await send('phone/company/usage', undefined, 401, mobile);
    await send('phone/company/digest', undefined, 401, mobile);
    assert.equal(report.total, 10);
    assert.equal(report.pages, 2);
    assert.equal(report.attempts.length, 8);
    const previous: RunUsage = await send(usage + '&page=1', undefined);
    const reservations = [...report.attempts, ...previous.attempts];
    assert.equal(new Set(reservations.map(row => row.jobId + '/' + row.attempt)).size, 10);
    const reviews = reservations.filter(row => row.mode === 'review');
    assert.deepEqual(reviews.map(row => [row.runnerId, row.adapter, row.employee, row.attempt, row.taskId]),
      [[target, 'coder', 'Mira', 2, 'export'], [first.id, 'demo', 'Mira', 1, 'export']]);
    assert.equal(report.groups.find(group => group.runnerId === target)?.provider, 'opencode');
    const observed = { tokens: { value: 125, reports: 1 }, requests: { value: 2, reports: 1 } };
    assert.deepEqual(report.groups.find(group => group.runnerId === target)?.metrics, observed);
    assert.deepEqual(finance.metrics, observed);
    assert.deepEqual(finance.providers[1].metrics, observed);
    assert.deepEqual(finance.rooms[0].metrics, observed);
    assert.deepEqual(finance.employees.find(row => row.employeeId === person.id)?.metrics, observed);
    assert.deepEqual(reviews[0].metrics, observed);
    assert.equal(reviews[1].metrics, undefined);
    assert.equal(report.groups.reduce((sum, group) => sum + group.repeats, 0), 1);
    assert.ok(reservations.every(row => Date.parse(row.deadline) - Date.parse(row.startedAt) === 300000));
    assert.doesNotMatch(JSON.stringify([report, previous]), /Room boundary|Review CSV|Columns verified|manifest|lease|input/);
    for (const room of rooms.filter(item => item !== first)) {
      const otherReport: RunUsage = await send('projects/' + room.project + '/usage?generation=1', undefined);
      assert.equal(otherReport.total, 8);
      assert.ok(otherReport.attempts.every(row => row.runnerId === room.id));
    }
    for (const room of rooms.filter(item => item !== first)) {
      const next = await claim(room.id);
      assert.ok(next?.job.mode === 'review');
      assert.equal(next.job.input.employee?.id, person.id);
      assert.deepEqual(next.job.expectedManifest, manifest(reference));
      assert.equal(next.job.input.submission?.sha, room.sha);
      await complete(room.id, next, verdict(room.sha));
    }
    for (const room of rooms) {
      const delivery = await claim(room.id);
      assert.ok(delivery?.job.mode === 'deliver');
      assert.equal(delivery.job.input.reviewedBase, 'a'.repeat(40));
      assert.deepEqual(delivery.job.input.commits.map(commit => commit.sha), [room.sha]);
    }
    // The comparison belongs to this room and the original approval, even
    // after a review transferred to another computer during execution.
    await send(route + '/cancel', {});
    await send(route + '/revise', { feedback: 'Review again' });
    await planWork(async (mode, result) => {
      const item = await claim(first.id);
      assert.ok(item && item.job.mode === mode);
      await complete(first.id, item, result);
    }, first.id);
    const draft: ProjectView = await send(route, undefined);
    assert.deepEqual(draft.previousApproval, { revisionId: first.revisionId, assignments: [],
      reviewer: { id: person.id, name: 'Mira', title: 'Reviewer', ...first.lead } });
    assert.equal(draft.reviewer, undefined);
    for (const room of rooms.filter(item => item !== first)) {
      assert.equal((await send('projects/' + room.project, undefined)).previousApproval, undefined);
    }
  } finally {
    server.close();
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});

test('transferring a failed implementation keeps its employee, prior spend and next attempt across package restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-transfer-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { ...computer, adapters: [...computer.adapters, ...other.adapters] };
    let token = await store.setLocalRunner(registration);
    const lead = { runnerId: localRunnerId, adapter: 'demo' };
    const project = await store.createProject({ name: 'Reports', repository: 'local', branch: 'main',
      objective: 'Review CSV', constraints: '', lead, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 9, minutes: 5 } });
    const run: Run = work => store.transaction({ project }, work);
    const person = await store.transaction('catalog', db => hire(db, { name: 'Sam', title: 'Engineer', managerId: null }));
    const drive = async (mode: string, result: object) => {
      const item = await store.claim(token);
      assert.ok(item && item.job.mode === mode);
      await run(async db => workflow.complete(db, await workflow.identifyRunner(db, token),
        item.job.id, item.lease, { ok: true, result }));
    };
    await planWork(drive, localRunnerId);
    const revisionId = (await store.detail(project)).revisions[0].id;
    await run(db => workflow.approve(db, project, revisionId, [{ roleId: 'writer', employeeId: person.id }]));
    const failed = await store.claim(token);
    assert.ok(failed?.job.mode === 'implement');
    await run(async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      failed.job.id, failed.lease, { ok: false, error: 'Provider interrupted' }));
    const source: TransferSource = { revisionId, jobId: failed.job.id, from: lead, status: 'failed', attempt: 1 };
    const options = await run(db => workflow.transferOptions(db, project, source));
    assert.deepEqual(options.destinations.map(item => item.adapter), ['coder']);
    const choice = { ...source, confirmed: true as const, version: 0, to: {
      runnerId: localRunnerId, adapter: 'coder', manifest: manifest(local),
    } };
    await run(db => workflow.transfer(db, project, choice));
    await assert.rejects(run(db => workflow.transfer(db, project, choice)), /changed/);
    await store.stop();
    store = await LocalStore.open(root);
    token = await store.setLocalRunner(registration);
    const current = await store.detail(project);
    assert.equal(current.project.phase, 'executing');
    assert.equal(current.project.budget?.used, 8);
    const moved = await store.claim(token);
    assert.ok(moved && moved.job.mode === 'implement');
    assert.equal(moved.job.attempt, 2);
    assert.equal(moved.job.id, failed.job.id);
    assert.equal(moved.job.input.employee?.id, person.id);
    assert.equal(moved.job.adapter, 'coder');
    assert.deepEqual(moved.job.expectedManifest, manifest(local));
    assert.equal((await store.detail(project)).project.budget?.used, 9);
    const report = await store.transaction({ project, readOnly: true }, db => runUsage(db, project, 1, 0));
    assert.equal(report.total, 9);
    assert.deepEqual(report.attempts.filter(item => item.mode === 'implement')
      .map(item => [item.adapter, item.employee, item.attempt]), [['coder', 'Sam', 2], ['demo', 'Sam', 1]]);
    assert.equal(report.groups.find(item => item.adapter === 'coder')?.repeats, 1);
    assert.equal(report.groups.find(item => item.adapter === 'demo')?.provider, 'reference');
    await assert.rejects(run(db => runUsage(db, project, 2, 0)), /run changed/);
    await assert.rejects(run(async db => workflow.heartbeat(db, await workflow.identifyRunner(db, token),
      failed.job.id, failed.lease)), /no longer owns/);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
