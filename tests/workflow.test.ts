import { runOutcomes } from '../src/shared/outcomes.js';
import type { StaffUsage } from '../src/shared/staff-usage.js';
import type { ControlPreview } from '../src/shared/impact.js';
import type { HistoryPage } from '../src/shared/history.js';
import { GitHubRateLimit } from '../src/server/github-rate.js';
import type { CardSummary } from '../src/shared/cards.js';
import { ingestReply, scanReplies } from '../src/server/github-replies.js';
import { flushPublication } from '../src/server/mailbox.js';
import { resumeAfterPublication } from '../src/server/workflow.js';
import type { Mailbox, Publication } from '../src/server/github-issues.js';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { appendEvent } from '../src/server/history.js';
import { migrate, transaction } from '../src/server/db.js';
import { checked } from '../src/runner/process.js';
import { agentModes, completionSchemas, type ProjectSetup, type RunnerJob } from '../src/shared/protocol.js';
import type { ProjectView } from '../src/shared/views.js';

interface Claim { lease: string; job: RunnerJob }
interface ResponseData { status: number; data: any; cookie: string | undefined }
const connectionString = process.env.SWARM_TEST_DATABASE_URL;

test('two runners plan, recover a lease, verify Git work, and retry pull request delivery', {
  skip: !connectionString || process.platform === 'win32', timeout: 90_000,
}, async () => {
  const { perform } = await import(new URL('../dist/runner/git.js', import.meta.url).href) as typeof import('../src/runner/git.js');
  const namespace = 'swarm_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const db = new pg.Pool({ connectionString, options: '-c search_path=' + namespace });
  const temp = await mkdtemp(join(tmpdir(), 'swarm-workflow-'));
  const previousEnv = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
    SWARM_TEST_PR_STATE: process.env.SWARM_TEST_PR_STATE };
  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;

  try {
    await admin.query('CREATE SCHEMA ' + namespace);
    await migrate(db);
    const seed = join(temp, 'seed'), remote = join(temp, 'remote.git'), bin = join(temp, 'bin');
    await mkdir(seed);
    await mkdir(bin);
    const git = (args: string[], cwd = seed) => checked('git', args, 'Fixture Git', { cwd });
    await git(['init', '-b', 'main']);
    await writeFile(join(seed, 'README.md'), 'Fixture repository\n');
    await git(['add', '.']);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'Seed']);
    await git(['clone', '--bare', seed, remote]);
    const gitConfig = join(temp, 'gitconfig');
    await git(['config', '--file', gitConfig, 'url.' + remote + '.insteadOf', 'https://github.com/fixture/swarm.git']);
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    const gh = join(bin, 'gh'), pr = join(temp, 'pr.json');
    await writeFile(gh, [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const child = require('node:child_process');",
      "const args = process.argv.slice(2);",
      "const path = process.env.SWARM_TEST_PR_STATE;",
      "if (args[1] === 'list' && fs.existsSync(path + '.broken')) { console.log('private-pr-output'); process.exit(0); }",
      "const prior = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : [];",
      "if (args[0] !== 'pr') process.exit(2);",
      "if (args[1] === 'list') { console.log(JSON.stringify(prior)); process.exit(0); }",
      "if (args[1] !== 'create' || prior.length || !args.includes('--draft')) process.exit(3);",
      "const head = args[args.indexOf('--head')+1];",
      "const remote = child.execFileSync('git',['ls-remote','origin','refs/heads/'+head],{encoding:'utf8'});",
      "const body = fs.readFileSync(0,'utf8');",
      "const url='https://github.com/fixture/swarm/pull/1';",
      "const mode=fs.existsSync(path+'.response') ? fs.readFileSync(path+'.response','utf8') : 'lost';",
      "fs.writeFileSync(path,JSON.stringify([{ url, isDraft:mode!=='ready', state:mode==='closed' ? 'CLOSED' : 'OPEN',",
      "  headRefName:head, baseRefName:args[args.indexOf('--base')+1],",
      "  headRefOid:remote.trim().split(/\\s/)[0], body, isCrossRepository:false }]));",
      "if (mode!=='lost') { console.log(mode==='wrong' ? url+'0' : url); process.exit(0); }",
      "console.error('Simulated lost GitHub response after creation'); process.exit(1);",
    ].join('\n') + '\n');
    await chmod(gh, 0o755);
    process.env.PATH = bin + delimiter + previousEnv.PATH;
    process.env.SWARM_TEST_PR_STATE = pr;

    const origin = 'https://hq.example.com', password = 'development-owner-secret';
    const destination = { repository: 'fixture/private', repositoryId: 91 };
    const published: Publication[] = [];
    let missing = '';
    let offline = true;
    const mailbox: Mailbox = { ...destination, async publish(item) {
      published.push(item);
      if (item.issue && !missing) {
        missing = item.marker;
        throw new Error('Simulated lost comment response');
      }
      if (item.marker === missing && offline) throw new Error('GitHub unreachable');
      return item.issue ?? published.length;
    } };
    const flush = () => flushPublication(db, mailbox, resumeAfterPublication);
    const webhook = { ...destination, installationId: 33, secret: 'test-secret-used-only-in-postgres-fixtures' };
    let verifyAccess: () => Promise<void> = async () => { throw Error('Installation unavailable'); };
    server = createApp(db, { origin, ownerPassword: password, mailbox: { ...mailbox, verifyAccess: () => verifyAccess() }, webhook }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/v1';
    let cookie = '';
    async function request(path: string, body?: object, token?: string): Promise<ResponseData> {
      const result = await fetch(endpoint + path, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token }
          : cookie ? { Cookie: cookie } : {}) },
      });
      return { status: result.status, data: await result.json(), cookie: result.headers.get('set-cookie')?.split(';')[0] };
    }
    async function ok<T = any>(path: string, body?: object, token?: string): Promise<T> {
      const response = await request(path, body, token);
      assert.ok(response.status >= 200 && response.status < 300, path + ' · ' + JSON.stringify(response.data));
      return response.data;
    }
    assert.equal((await request('/projects')).status, 401);
    const activity = '/workspace/activity';
    assert.equal((await request(activity)).status, 401);
    const login = await request('/login', { password });
    assert.equal(login.status, 200);
    cookie = login.cookie!;
    async function enroll(name: string, publisher: boolean) {
      const registration = { timed: true as const, name, publisher, slots: 1, adapters: [{ name: 'reference', modes: agentModes }] };
      let runner: { id: string; token: string };
      if (name === 'beta') {
        const { code, proof } = await ok('/runner/pair', registration);
        assert.equal((await request('/pairings/preview', { code }, proof)).status, 401);
        const preview = await ok('/pairings/preview', { code });
        assert.deepEqual(preview.registration, registration);
        await ok('/pairings/' + preview.id + '/decision', { approve: true });
        const result = await ok('/runner/pair/confirm', {}, proof);
        assert.equal(result.status, 'paired');
        runner = { id: result.id, token: proof };
      } else {
        const { code } = await ok('/enrollment-codes', {});
        runner = await ok('/runner/enroll', { code, registration });
        assert.equal((await request('/runner/enroll', { code, registration })).status, 401);
      }
      return { ...runner, config: { ...registration, server: endpoint, workRoot: join(temp, name),
        adapters: [{ name: 'reference', builtin: 'reference' as const }] } };
    }
    const alpha = await enroll('alpha', true), beta = await enroll('beta', false), isolated = await enroll('isolation', true);
    const setup: ProjectSetup = {
      limits: { attempts: 2, minutes: 20 }, name: 'First project', repository: 'https://github.com/fixture/swarm', branch: 'main', objective: 'Deliver the reference example.',
      constraints: '', runnerIds: [alpha.id, beta.id], lead: { runnerId: alpha.id, adapter: 'reference' }, publisherId: alpha.id,
    };
    const empty = await ok(activity);
    assert.deepEqual(Object.keys(empty), ['marker']);
    assert.equal((await ok('/workspace')).activity, empty.marker);
    const { id } = await ok<{ id: string }>('/projects', setup);
    const created = await ok(activity);
    assert.notEqual(created.marker, empty.marker);
    assert.match(created.marker, /^[0-9a-f]{64}$/);
    await assert.rejects(transaction(db, async client => {
      await appendEvent(client, id, 1, 'discard');
      throw Error('rollback');
    }), /rollback/);
    assert.deepEqual(await ok(activity), created);
    const { id: separate } = await ok<{ id: string }>('/projects', { ...setup, name: 'Other project', objective: 'Separate context',
      runnerIds: [isolated.id], lead: { runnerId: isolated.id, adapter: 'reference' }, publisherId: isolated.id });
    const path = '/projects/' + id;
    const view = () => ok<ProjectView>(path);
    const replay = () => ok<HistoryPage>(path + '/history');
    const opening = await replay();
    assert.ok(opening.events.length);
    assert.doesNotMatch(JSON.stringify(opening), /Separate context/);
    assert.equal((await request(path + '/history?before=bad')).status, 422);
    assert.equal((await request('/projects/' + randomUUID() + '/history')).status, 404);
    const claim = (runner: typeof alpha) => ok<Claim | null>('/runner/claim', {}, runner.token);
    async function next(runner: typeof alpha, mode: RunnerJob['mode']) {
      const value = await claim(runner);
      assert.ok(value, runner.config.name + ' has no queued job for ' + mode);
      assert.equal(value.job.mode, mode);
      assert.equal(value.job.project.id, id);
      assert.equal(value.job.project.objective, setup.objective);
      return value;
    }
    const jobPath = (item: Claim, action: string) => '/runner/jobs/' + item.job.id + '/' + action;
    async function complete(runner: typeof alpha, item: Claim) {
      let outcome: { ok: true; result: unknown } | { ok: false; error: string };
      try {
        const result = await perform(item.job, runner.config, {
          signal: AbortSignal.timeout(10_000), progress: () => {},
          confirmLease: () => ok(jobPath(item, 'heartbeat'), { lease: item.lease }, runner.token),
        });
        outcome = { ok: true, result };
      } catch (error) { outcome = { ok: false, error: String(error) }; }
      await ok(jobPath(item, 'complete'), { ...outcome, lease: item.lease }, runner.token);
      return outcome;
    }
    async function run(runner: typeof alpha, mode: RunnerJob['mode']) {
      const outcome = await complete(runner, await next(runner, mode));
      assert.ok(outcome.ok, outcome.ok ? undefined : outcome.error);
    }

    const other = await claim(isolated);
    assert.equal(other?.job.project.id, separate);
    assert.equal(other?.job.project.objective, 'Separate context');
    await ok('/projects/' + separate + '/cancel', {});
    assert.equal((await request(jobPath(other!, 'heartbeat'), { lease: other!.lease }, isolated.token)).status, 409);
    assert.equal(await claim(isolated), null);
    assert.ok((await view()).events.every(event => !event.message.includes('Other project')));

    await run(alpha, 'inspect');
    await run(alpha, 'delegate');
    const waiting = await view();
    assert.equal(waiting.project.phase, 'owner_input');
    assert.equal(await claim(beta), null);
    assert.equal((await request(path + '/answer', { questionJob: randomUUID(), answer: 'Yes' })).status, 409);
    // Simulate both native origins against the same coordinator and real database.
    const android = 'https://localhost', ios = 'capacitor://localhost';
    const phone = async (route: string, method: string, origin: string, token?: string, body?: object) =>
      fetch(endpoint + '/phone' + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const cors = await phone('/connect', 'OPTIONS', ios);
    assert.equal(cors.status, 204);
    assert.equal(cors.headers.get('access-control-allow-origin'), ios);
    assert.equal(cors.headers.get('access-control-allow-credentials'), null);
    assert.equal((await phone('/workspace', 'GET', android)).status, 401);
    const ticket = await ok('/phones/code', {});
    const connect = (code: string, origin = android) => phone('/connect', 'POST', origin, undefined, { code, name: 'Test phone' });
    assert.equal((await connect(ticket.code, 'https://foreign.example.com')).status, 403);
    const fresh = await ok('/phones/code', {});
    assert.equal((await connect(ticket.code)).status, 401);
    const attempts = await Promise.all([connect(fresh.code), connect(fresh.code)]);
    assert.deepEqual(attempts.map(item => item.status).sort(), [201, 401]);
    const { credential } = await attempts.find(item => item.ok)!.json();
    assert.equal((await request('/projects', undefined, credential)).status, 401);
    for (const route of ['/enrollment-codes', '/phones/code', '/pairings/preview', '/github/restore']) {
      assert.equal((await phone(route, 'POST', android, credential, {})).status, 403);
    }
    assert.deepEqual(await (await phone(activity, 'GET', android, credential)).json(), await ok(activity));
    assert.equal((await phone(activity, 'POST', ios, credential, {})).status, 403);
    // A paired phone may read the computer state. Only the owner session
    // can change it, and two tabs must not both apply the same command.
    const pcRoute = '/runners/' + beta.id + '/control';
    const pauseComputer = { paused: true, version: 0 };
    assert.equal((await phone(pcRoute, 'POST', android, credential, pauseComputer)).status, 403);
    assert.equal((await request(pcRoute, pauseComputer, beta.token)).status, 401);
    const pauses = await Promise.all([request(pcRoute, pauseComputer), request(pcRoute, pauseComputer)]);
    assert.deepEqual(pauses.map(item => item.status).sort(), [200, 409]);
    const machines = await (await phone('/runners', 'GET', ios, credential)).json() as { id: string; control: object }[];
    assert.deepEqual(machines.find(item => item.id === beta.id)?.control, { paused: true, version: 1 });
    assert.equal((await phone(pcRoute, 'POST', ios, credential, { paused: false, version: 1 })).status, 403);
    assert.deepEqual(await ok(pcRoute, { paused: false, version: 1 }), { paused: false, version: 2 });
    const { id: employeeId } = await ok<{ id: string }>('/employees', { name: 'Sam', title: 'Engineer' });
    const structure = { name: 'Design', director: employeeId, members: [employeeId] };
    const group = await ok('/departments', { type: 'create', roster: structure });
    const phoneGroups = await phone('/departments', 'GET', android, credential);
    assert.deepEqual(await phoneGroups.json(), [{ ...structure, ...group }]);
    assert.equal((await phone('/departments', 'POST', ios, credential, { type: 'archive', ...group })).status, 403);
    const reviseRoster = (name: string) => request('/departments',
      { type: 'edit', ...group, roster: { ...structure, name } });
    const competing = await Promise.all([reviseRoster('Web'), reviseRoster('Mobile')]);
    assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
    assert.equal((await request('/departments', { type: 'archive', ...group })).status, 409);
    await ok('/departments', { type: 'archive', id: group.id, version: 2 });
    assert.deepEqual(await ok('/departments'), []);
    const commandSetup = { ...setup, runnerIds: [isolated.id], lead: { ...setup.lead, runnerId: isolated.id },
      publisherId: isolated.id, direct: { employeeId, acceptance: ['Check export'],
      check: { executable: 'npm', args: ['test'] } } };
    assert.equal((await phone('/projects', 'POST', android, credential, commandSetup)).status, 403);
    assert.equal((await phone(path + '/revise', 'POST', ios, credential,
      { feedback: 'Run command', setup: commandSetup })).status, 403);
    // Browser prepares the command. Only the exact resulting assignment can be approved by a paired phone.
    const directPath = '/projects/' + (await ok('/projects', commandSetup)).id;
    const inspection = await claim(isolated);
    assert.ok(inspection && inspection.job.mode === 'inspect');
    assert.equal((await complete(isolated, inspection)).ok, true);
    const proposed: ProjectView = await (await phone(directPath, 'GET', ios, credential)).json();
    assert.equal(proposed.project.phase, 'review');
    assert.equal(await claim(isolated), null);
    const decision = { revisionId: proposed.revisions[0].id, people: [{ roleId: 'assignee', employeeId }] };
    assert.equal((await phone(directPath + '/approve', 'POST', ios, credential, decision)).status, 200);
    assert.equal((await phone(directPath + '/approve', 'POST', android, credential, decision)).status, 409);
    const directWork = await claim(isolated);
    assert.equal(directWork?.job.input.employee?.id, employeeId);
    assert.equal(directWork?.job.mode, 'implement');
    const meetingRoute = directPath + '/meetings';
    const schedule = { type: 'start', previous: 0, revisionId: decision.revisionId, agenda: 'Review evidence',
      artifact: 'Summary', minutes: 1, rounds: 2, roles: ['assignee'] };
    assert.equal((await phone(meetingRoute, 'POST', android, credential, schedule)).status, 200);
    const meeting = await (await phone(meetingRoute + '/1', 'GET', ios, credential)).json();
    const reply = { lease: directWork!.lease, replyTo: meeting.rounds[0].postId, text: 'Evidence' };
    const send = () => request(jobPath(directWork!, 'message'), reply, isolated.token);
    assert.deepEqual((await Promise.all([send(), send()])).map(r => r.status).sort(), [201, 409]);
    await ok(meetingRoute, { type: 'next', version: 2, meetingId: meeting.id, prompt: 'Confirm' });
    const roundTwo = await ok(meetingRoute + '/1');
    reply.replyTo = roundTwo.rounds[1].postId;
    await db.query('UPDATE meetings SET record_text=$1 WHERE id=$2', [
      JSON.stringify({ ...roundTwo, deadline: new Date(0).toISOString() }), meeting.id]);
    assert.equal((await send()).status, 409);
    assert.equal((await ok(meetingRoute + '/1')).state, 'expired');
    assert.equal((await phone(meetingRoute, 'POST', ios, credential, {
      type: 'cancel', meetingId: meeting.id, version: 3, reason: 'Time limit',
    })).status, 200);
    assert.equal((await ok(meetingRoute + '/1')).state, 'cancelled');
    assert.equal((await ok(directPath)).project.budget.used, 1);
    await ok(directPath + '/cancel', {});
    const archived = await ok<HistoryPage>(directPath + '/history');
    const meetingEvent = archived.events.find(e => e.message === 'Owner opened meeting #1 round 1');
    assert.ok(meetingEvent?.frame);
    const earlier = archived.checkpoints[meetingEvent.frame];
    assert.equal(earlier.phase, 'executing');
    assert.equal(earlier.jobs.find(j => j.id === directWork?.job.id)?.status, 'running');
    assert.equal(archived.checkpoints[archived.events[0].frame!].phase, 'cancelled');
    assert.doesNotMatch(JSON.stringify(archived), /Review evidence|Confirm|Time limit/);
    assert.equal((await phone('/team-templates', 'GET', android, credential)).status, 403);
    assert.equal((await phone(path + '/history', 'GET', ios, credential)).status, 200);
    assert.equal((await phone(path + '/history', 'POST', android, credential, {})).status, 403);
    assert.equal((await phone('/company/control', 'GET', android, credential)).status, 200);
    assert.equal((await phone('/team-templates', 'POST', ios, credential, {})).status, 403);
    const settings = await (await phone('/workspace', 'GET', ios, credential)).json();
    assert.equal(settings.managePhones, false);
    assert.equal(settings.departmentApprovals, true);
    assert.equal((await phone('/departments/usage', 'GET', android, credential)).status, 200);
    assert.equal((await phone('/departments/usage', 'POST', ios, credential, {})).status, 403);
    const pause = { paused: true, version: settings.control.version };
    assert.equal((await phone('/company/control', 'POST', android, credential, pause)).status, 200);
    assert.equal((await phone('/company/control', 'POST', ios, credential, pause)).status, 409);
    const preview = () => ok<ControlPreview>('/company/control');
    const beforeAnswer = await preview();
    assert.equal(beforeAnswer.paused, true);
    assert.equal(beforeAnswer.rooms.length, 0);
    assert.equal((await phone(path + '/budget', 'POST', ios, credential, { generation: 1, previous: 2, attempts: 3 })).status, 200);
    const answer = { questionJob: waiting.project.questionJob, answer: 'Yes' };
    assert.equal((await phone(path + '/answer', 'POST', android, credential, answer)).status, 200);
    assert.equal((await view()).project.phase, 'planning');
    assert.equal(await claim(alpha), null);
    const frozen = (await ok('/workspace')).control;
    assert.equal(frozen.paused, true);
    assert.equal(frozen.queued, 1);
    const unfreeze = { paused: false, version: frozen.version };
    assert.equal((await request('/company/control', { ...unfreeze, preview: beforeAnswer.preview })).status, 409);
    assert.equal((await request('/company/control', { ...unfreeze, preview: 'invalid' })).status, 422);
    const refreshed = await preview();
    assert.equal(refreshed.rooms[0].id, id);
    assert.equal(refreshed.rooms[0].budget?.attempts, 3);
    assert.equal(refreshed.rooms[0].budget?.used, 1);
    assert.equal(refreshed.queued, 1);
    assert.equal((await phone('/company/control', 'POST', ios, credential, { ...unfreeze, preview: refreshed.preview })).status, 200);
    assert.equal((await phone(path + '/answer', 'POST', android, credential, answer)).status, 409);
    const [paired] = await ok('/phones');
    assert.deepEqual(Object.keys(paired).sort(), ['expiresAt', 'id', 'name']);
    await ok('/phones/' + paired.id + '/revoke', {});
    assert.equal((await phone(activity, 'GET', ios, credential)).status, 401);
    assert.equal((await phone(path, 'GET', ios, credential)).status, 401);
    assert.equal((await phone(path + '/history', 'GET', ios, credential)).status, 401);
    assert.equal((await phone('/company/control', 'GET', ios, credential)).status, 401);
    assert.equal((await phone(path + '/answer', 'POST', ios, credential, answer)).status, 401);
    const oldCode = await ok('/phones/code', {});
    await db.query("UPDATE phone_codes SET expires_at=now() - interval '1 second'");
    assert.equal((await connect(oldCode.code)).status, 401);
    const expired = await connect((await ok('/phones/code', {})).code, ios);
    await db.query("UPDATE phones SET expires_at=now() - interval '1 second'");
    assert.equal((await phone('/workspace', 'GET', ios, (await expired.json()).credential)).status, 401);
    const another = await connect((await ok('/phones/code', {})).code, ios);
    assert.equal((await phone('/logout', 'POST', ios, (await another.json()).credential, {})).status, 200);
    assert.deepEqual(await ok('/phones'), []);
    await run(alpha, 'delegate');
    // Both machines can see work, but only one attempt remains. The losing claim must be free.
    const [a, b] = await Promise.all([claim(alpha), claim(beta)]);
    assert.equal(Number(!!a) + Number(!!b), 1);
    const reserved = a ?? b!;
    assert.equal(reserved.job.mode, 'investigate');
    assert.deepEqual((await view()).project.budget, { attempts: 3, minutes: 20, used: 3, held: 2 });
    const change = { generation: 1, previous: 3, attempts: 9 };
    assert.equal((await request(path + '/budget', change, alpha.token)).status, 401);
    const answers = await Promise.all([request(path + '/budget', change), request(path + '/budget', change)]);
    assert.deepEqual(answers.map(item => item.status).sort(), [200, 409]);
    assert.ok((await complete(a ? alpha : beta, reserved)).ok);
    if (!a) await run(alpha, 'investigate');
    if (!b) await run(beta, 'investigate');
    await run(beta, 'investigate');
    await run(alpha, 'draft');
    await run(beta, 'critique');
    await run(alpha, 'revise');
    const review = await view();
    assert.equal(review.project.phase, 'review');
    assert.equal(review.project.budget?.used, 8);
    assert.equal(review.revisions[0].plan.tasks.length, 3);
    assert.equal(await claim(alpha), null);
    assert.equal((await request(path + '/approve', { revisionId: randomUUID() })).status, 409);
    const hire = await ok<{ id: string }>('/employees', { name: 'Atlas', title: 'Writer' });
    const template = { name: 'Delivery', members: [hire.id], reviewerId: employeeId };
    const library = '/team-templates';
    assert.equal((await request(library, undefined, alpha.token)).status, 401);
    assert.equal((await request(library, { ...template, approved: true })).status, 422);
    const saved = await ok(library, template);
    assert.deepEqual(await ok(library), [{ id: saved.id, ...template }]);
    const mapping = { revisionId: review.revisions[0].id, templateId: saved.id,
      people: [{ roleId: 'writer-a', employeeId: hire.id }] };
    assert.equal((await request('/projects/' + separate + '/team-preview', mapping)).status, 409);
    assert.deepEqual(await ok(path + '/team-preview', mapping),
      { revisionId: mapping.revisionId, people: mapping.people, reviewerId: employeeId });
    assert.deepEqual(await view(), review);
    await ok(library + '/' + saved.id + '/remove', {});
    assert.equal((await request(path + '/team-preview', mapping)).status, 404);
    assert.deepEqual(await ok(library), []);
    assert.equal((await request(path + '/approve', { revisionId: review.revisions[0].id,
      mailbox: { ...destination, repositoryId: 99 } })).status, 409);
    const installation = { id: webhook.installationId };
    const suspension = { action: 'suspend', installation };
    const suspend = (delivery = randomUUID()) => sendEvent(suspension, delivery, webhook.secret, 'installation');
    const removeRepo = (id: number) => sendEvent({ action: 'removed', installation, repositories_removed: [{ id }] },
      randomUUID(), webhook.secret, 'installation_repositories');
    const hold = async () => (await ok('/workspace')).githubHold;
    const restore = (version: string) => request('/github/restore', { version, repositoryId: destination.repositoryId });
    assert.equal(await sendEvent(suspension, randomUUID(), 'wrong', 'installation'), 401);
    assert.equal(await sendEvent({ ...suspension, installation: { id: 7 } }, randomUUID(), webhook.secret, 'installation'), 204);
    assert.equal(await removeRepo(77), 204);
    assert.equal(await hold(), undefined);
    assert.equal(await sendEvent({ action: 'removed', installation, repositories_removed: [], repository_selection: 'selected' },
      randomUUID(), webhook.secret, 'installation_repositories'), 202);
    assert.equal((await hold()).reason, 'selection');
    const suspensionId = randomUUID();
    assert.equal(await suspend(suspensionId), 202);
    const suspended = await hold();
    assert.equal(suspended.reason, 'suspend');
    assert.equal(await sendEvent({ action: 'unsuspend', installation }, randomUUID(), webhook.secret, 'installation'), 204);
    assert.equal((await request(path + '/approve', { revisionId: review.revisions[0].id, mailbox: destination })).status, 409);
    assert.equal((await restore(suspended.version)).status, 503);
    verifyAccess = async () => { assert.equal(await removeRepo(destination.repositoryId), 202); };
    assert.equal((await restore(suspended.version)).status, 409);
    verifyAccess = async () => {};
    const removed = await hold();
    assert.equal(removed.reason, 'removed');
    assert.equal((await restore(removed.version)).status, 200);
    assert.equal((await restore(removed.version)).status, 409);
    assert.equal(await suspend(suspensionId), 202);
    assert.equal(await hold(), undefined);
    await ok(path + '/approve', { revisionId: review.revisions[0].id, mailbox: destination,
      people: [{ roleId: 'writer-a', employeeId: hire.id }] });

    const dispatch = (await ok('/workspace')).control;
    const plannedPause = await preview();
    assert.equal(plannedPause.rooms.length, 1);
    assert.equal(plannedPause.rooms[0].threads.filter(t => t.state === 'queued').length, 4);
    assert.equal(plannedPause.rooms[0].jobs.length, 2);
    assert.ok(!JSON.stringify(plannedPause).includes(setup.objective));
    assert.deepEqual(await preview(), plannedPause);
    const extra = await ok('/projects', commandSetup);
    const select = { version: dispatch.version, paused: true, keep: { id: extra.id, generation: 1 } };
    assert.equal((await request('/company/control', select)).status, 409);
    assert.equal((await request('/company/control', { ...select, preview: plannedPause.preview })).status, 409);
    const selective = await ok('/company/control', { ...select, preview: (await preview()).preview });
    assert.equal(selective.keep.id, extra.id);
    assert.equal(await flush(), false);
    assert.equal(await claim(alpha), null);
    assert.equal(await claim(beta), null);
    const exempt = await claim(isolated);
    assert.equal(exempt?.job.project.id, extra.id);
    const stopped = await ok('/company/control', { version: selective.version, paused: true });
    assert.equal(stopped.keep, undefined);
    assert.equal((await request(jobPath(exempt!, 'heartbeat'), { lease: exempt!.lease }, isolated.token)).status, 409);
    await ok('/projects/' + extra.id + '/cancel', {});
    assert.equal(stopped.queued, 2);
    assert.equal(await flush(), false);
    assert.equal(published.length, 0);
    assert.equal(await claim(alpha), null);
    assert.equal(await claim(beta), null);
    await ok('/company/control', { version: stopped.version, paused: false });
    // Throttling before a POST leaves the objective queued across coordinator restarts.
    const limited = (sentWrite = false) => new GitHubRateLimit(new Date(Date.now() + 120_000), sentWrite);
    const release = () => db.query('UPDATE github_limits SET retry_at=now()');
    const snapshot = await preview();
    const keepRun = await ok('/company/control', { paused: true, version: snapshot.version, preview: snapshot.preview,
      keep: { id, generation: snapshot.rooms[0].generation } });
    let fenced = false;
    assert.ok(await flushPublication(db, { ...destination, async publish(_, beforeWrite) {
      await beforeWrite!();
      await ok('/company/control', { paused: true, version: keepRun.version });
      await assert.rejects(beforeWrite!(), /no longer authorized/);
      fenced = true;
      throw limited();
    } }, resumeAfterPublication));
    assert.ok(fenced, 'Publication must honor a full pause even after selective preflight passed');
    await ok('/company/control', { version: keepRun.version + 1, paused: false });
    await migrate(db);
    const pausedThreads = (await view()).threads!;
    assert.equal(pausedThreads.length, 4);
    assert.ok(pausedThreads.every(thread => thread.retryAt && Date.parse(thread.retryAt) > Date.now()));
    assert.equal(await flush(), false);
    assert.equal(published.length, 0);
    await release();
    for (let i = 0; i < 4; i++) assert.ok(await flush());
    assert.equal(await flush(), false);
    assert.equal(published.length, 4);
    assert.equal(published[0].reconcile, false);
    assert.ok(published.slice(1).every(row => row.body.includes('Objective #1')));
    const target = (await view()).threads?.find(item => item.taskId === 'first');
    assert.ok(target?.issue);
    const event = {
      action: 'created', repository: { full_name: destination.repository, id: destination.repositoryId, private: true },
      installation: { id: 33 }, issue: { number: target.issue, body: '<!-- swarm-' + target.id + ':issue -->' },
      comment: { id: 123, user: { type: 'User', id: 19 }, body: 'This is not the canonical body' },
    };
    async function sendEvent(value: object, delivery = randomUUID(), secret = webhook.secret, kind = 'issue_comment') {
      const body = JSON.stringify(value);
      const response = await fetch(endpoint + '/github/webhook', {
        method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': kind,
          'X-GitHub-Delivery': delivery, 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') },
      });
      return response.status;
    }
    const deliveryId = randomUUID();
    assert.equal(await sendEvent(event, deliveryId, 'wrong'), 401);
    assert.equal(await sendEvent({ ...event, installation: { id: 9 } }), 204);
    assert.equal(await sendEvent({ ...event, issue: { ...event.issue, pull_request: {} } }), 204);
    assert.equal(await sendEvent({ ...event, comment: { ...event.comment, user: { type: 'Bot', id: 19 } } }), 204);
    assert.equal(await sendEvent({ ...event, issue: { ...event.issue, number: 777 } }), 202);
    assert.equal((await db.query('SELECT count(*) FROM github_replies')).rows[0].count, '0');
    assert.equal(await sendEvent(event, deliveryId), 202);
    assert.equal(await sendEvent(event, deliveryId), 202);
    assert.equal(await sendEvent(event), 202);
    const source = { ...destination, async readReply(issue: number, marker: string, comment: string, author: string) {
      assert.equal(marker, 'swarm-' + target.id);
      assert.deepEqual([issue, comment, author], [target.issue, '123', '19']);
      return { text: 'Approved. Please check the title.', login: 'fixture-human' };
    } };
    assert.ok(await ingestReply(db, { ...destination, async readReply() {
      await suspend();
      return { text: 'Response in flight at suspension', login: 'fixture-human' };
    } }));
    assert.equal((await view()).discussion.some(post => post.kind === 'github'), false);
    assert.equal(await ingestReply(db, source), false);
    assert.equal(await scanReplies(db, { ...destination, async listReplies() { throw Error('unexpected scan'); } }), false);
    assert.equal((await restore((await hold()).version)).status, 200);
    assert.ok(await scanReplies(db, { ...destination, async listReplies() { throw limited(); } }));
    assert.equal(await ingestReply(db, source), false);
    assert.equal(await scanReplies(db, { ...destination, async listReplies() { throw Error('unexpected scan'); } }), false);
    await release();
    assert.ok(await ingestReply(db, { ...destination, async readReply() { throw limited(); } }));
    assert.equal((await db.query('SELECT delay_minutes FROM github_limits')).rows[0].delay_minutes, 4);
    await release();
    await db.query('UPDATE github_replies SET retry_at=now() WHERE delivery=$1', [deliveryId]);
    assert.equal(await ingestReply(db, { ...destination, async readReply() {
      throw new Error('Issue identity changed.');
    } }), true);
    assert.equal((await view()).discussion.some(post => post.kind === 'github'), false);
    assert.equal(await ingestReply(db, source), false);
    await db.query('UPDATE github_replies SET retry_at=now() WHERE delivery=$1', [deliveryId]);
    assert.equal(await ingestReply(db, source), true);
    assert.equal(await ingestReply(db, source), false);
    const discussion = (await view()).discussion.filter(post => post.kind === 'github');
    assert.equal(discussion.length, 1);
    assert.equal(discussion[0].author, '@fixture-human');
    assert.match(discussion[0].text, /^Approved.*[\s\S]*issuecomment-123/);
    // Simulate a lost webhook, a scan interrupted by network failure and two
    // coordinator processes trying to recover the same page after a restart.
    await db.query("UPDATE github_threads SET scan_at=now()+interval '1 hour' WHERE id<>$1", [target.id]);
    await assert.rejects(scanReplies(db, { ...destination, async listReplies() { throw new Error('Disconnected'); } }), /Disconnected/);
    const scanner = { ...destination, async listReplies(issue: number, marker: string, page: number) {
      assert.deepEqual([issue, marker], [target.issue, 'swarm-' + target.id]);
      return { more: page === 1, comments: [{ commentId: page === 1 ? '123' : '124', authorId: '19' }] };
    } };
    assert.equal(await scanReplies(db, scanner), false);
    await db.query('UPDATE github_threads SET scan_at=now() WHERE id=$1', [target.id]);
    assert.equal(await scanReplies(db, scanner), true);
    assert.deepEqual((await Promise.all([scanReplies(db, scanner), scanReplies(db, scanner)])).sort(), [false, true]);
    assert.equal(await sendEvent({ ...event, comment: { ...event.comment, id: 124 } }), 202);
    assert.equal(await ingestReply(db, { ...destination, async readReply(issue, marker, comment, author) {
      assert.equal(marker, 'swarm-' + target.id);
      assert.deepEqual([issue, comment, author], [target.issue, '124', '19']);
      return { text: 'Recovered after restart', login: 'fixture-human' };
    } }), true);
    assert.equal(await ingestReply(db, source), false);
    assert.equal((await view()).discussion.filter(post => post.kind === 'github').length, 2);
    assert.deepEqual((await view()).project.decisions, review.project.decisions);
    const manage = '/employees/' + hire.id + '/manage';
    await ok(manage, { type: 'pause', paused: true });
    assert.equal(await claim(alpha), null);
    const second = await next(beta, 'implement');
    await ok(manage, { type: 'pause', paused: false });
    assert.equal(await claim(alpha), null);
    assert.equal((await ok<CardSummary[]>('/board')).find(card => card.key.endsWith('/first'))?.state, 'budget');
    await ok(path + '/budget', { generation: 1, previous: 9, attempts: 30 });
    const first = await next(alpha, 'implement');
    assert.ok(first.job.input.discussion?.some(post => post.kind === 'github'));
    assert.equal(first.job.input.task?.id, 'first');
    assert.equal(second.job.input.task?.id, 'second');
    assert.equal(await claim(alpha), null);
    assert.ok((await complete(beta, second)).ok);
    await db.query("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [first.job.id]);
    const reassigned = await next(beta, 'implement');
    assert.equal(reassigned.job.input.employee?.id, hire.id);
    assert.equal(reassigned.job.id, first.job.id);
    assert.equal(reassigned.job.attempt, 2);
    const board = () => ok<CardSummary[]>('/board');
    const moved = (await board()).find(card => card.key === review.revisions[0].id + '/first');
    assert.equal(moved?.runnerId, (await view()).jobs.find(row => row.id === first.job.id)?.runnerId);
    assert.equal(moved?.employeeId, hire.id);
    assert.equal(moved?.attempt, 2);
    assert.equal(moved?.generation, review.project.generation);
    assert.equal((await request(jobPath(first, 'complete'), { lease: first.lease, ok: true, result: {} }, alpha.token)).status, 409);
    const afterRetry = await complete(beta, reassigned);
    assert.ok(afterRetry.ok, afterRetry.ok ? undefined : afterRetry.error);
    assert.equal(await claim(alpha), null);
    for (let i = 0; i < 3; i++) assert.ok(await flush());
    assert.equal(await flush(), false);
    assert.equal(await claim(alpha), null);
    const stuck = (await view()).threads?.find(row => row.state === 'uncertain');
    assert.ok(stuck);
    assert.equal((await board()).find(card => card.key.endsWith('/handoff'))?.state, 'waiting');
    assert.equal((await board()).find(card => card.key.endsWith('/' + stuck.taskId))?.state, 'publishing');
    const recoverPath = path + '/threads/' + stuck.id + '/recover';
    assert.ok(stuck.recoveryId);
    assert.equal(stuck.retryAt, null);
    const stale = { confirmedAbsent: true, recoveryId: stuck.recoveryId };
    await ok(recoverPath, { confirmedAbsent: false, recoveryId: stuck.recoveryId });
    assert.ok(await flush());
    const repeated = (await view()).threads?.find(row => row.id === stuck.id);
    assert.ok(repeated?.recoveryId);
    assert.notEqual(repeated.recoveryId, stuck.recoveryId);
    assert.equal((await request(recoverPath, stale)).status, 409);
    assert.equal(await flush(), false);
    offline = false;
    await ok(recoverPath, { confirmedAbsent: false, recoveryId: repeated.recoveryId });
    assert.ok(await flush());
    assert.equal(published.filter(item => item.marker === missing && item.issue && !item.reconcile).length, 1);
    const handoff = await next(alpha, 'implement');
    assert.deepEqual(handoff.job.input.commits.map(commit => commit.task), ['first', 'second']);
    const handoffResult = await complete(alpha, handoff);
    assert.ok(handoffResult.ok, handoffResult.ok ? undefined : handoffResult.error);

    assert.equal(await claim(alpha), null);
    // Deletion during preflight invalidates the attempt. A stale response
    // cannot release delivery, even if the installation is restored later.
    let blockedWrite = false;
    assert.ok(await flushPublication(db, { ...destination, async publish(item, beforeWrite) {
      assert.equal(item.reconcile, false);
      await sendEvent({ action: 'deleted', installation }, randomUUID(), webhook.secret, 'installation');
      await assert.rejects(beforeWrite!(), /no longer authorized/);
      blockedWrite = true;
      return item.issue!;
    } }, resumeAfterPublication));
    assert.ok(blockedWrite);
    await migrate(db);
    assert.equal(await flush(), false);
    assert.equal(await claim(alpha), null);
    const deleted = await hold();
    assert.equal(deleted.reason, 'deleted');
    assert.equal((await restore(deleted.version)).status, 200);
    assert.ok(await flush());
    assert.equal(published.at(-1)?.reconcile, true);
    assert.equal((await view()).threads?.filter(row => row.state === 'confirmed').length, 3);
    const delivery = await next(alpha, 'deliver');
    const mismatch = await request(jobPath(delivery, 'complete'), { lease: delivery.lease, ok: true,
      result: { sha: 'a'.repeat(40), base: delivery.job.project.base, branch: 'swarm/' + id + '/1/integration',
        url: 'https://github.com/fixture/swarm/pull/1', checks: ['node --version'] } }, alpha.token);
    assert.equal(mismatch.status, 422);
    assert.equal((await view()).project.phase, 'verifying');
    await writeFile(pr + '.broken', '');
    await assert.rejects(perform(delivery.job, alpha.config, { signal: AbortSignal.timeout(10_000),
      progress: () => {}, confirmLease: async () => {} }),
    { message: 'Invalid pull request response. Check the GitHub CLI on the publishing runner.' });
    await rm(pr + '.broken');
    const failedCheck = structuredClone(delivery.job);
    failedCheck.input.plan!.checks = [{ executable: 'node', args: ['-e', "console.error('private-check-output');process.exitCode=17"] }];
    await assert.rejects(perform(failedCheck, alpha.config, { signal: AbortSignal.timeout(10_000),
      progress: () => {}, confirmLease: async () => {} }), { message: 'Verification check 1 failed (exit 17)' });
    const initial = await git(['rev-parse', 'HEAD']);
    assert.equal(delivery.job.project.base, initial);

    await mkdir(join(seed, 'swarm-demo'));
    await writeFile(join(seed, 'swarm-demo', 'first.txt'), 'Conflicting change on the target branch');
    await git(['add', '.']);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'Conflict']);
    await git(['push', remote, 'main']);
    await assert.rejects(perform(delivery.job, alpha.config, { signal: AbortSignal.timeout(10_000),
      progress: () => {}, confirmLease: async () => {} }), /Integrate first.*conflict/);
    await git(['reset', '--hard', initial]);
    await writeFile(join(seed, 'README.md'), 'A compatible change on the target branch.\n');
    await git(['add', '.']);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'Advance target']);
    const advanced = await git(['rev-parse', 'HEAD']);
    await git(['push', '--force-with-lease=refs/heads/main:' +
      await git(['--git-dir=' + remote, 'rev-parse', 'refs/heads/main']), remote, 'main']);

    const pinned = structuredClone(delivery.job);
    pinned.input.reviewedBase = initial;
    await assert.rejects(perform(pinned, alpha.config, { signal: AbortSignal.timeout(10_000),
      progress: () => {}, confirmLease: async () => {} }), /Reviewed base changed/);
    const integrationRef = 'refs/heads/swarm/' + id + '/1/integration';
    const remoteGit = (...args: string[]) => git(['--git-dir=' + remote, ...args]);
    const head = () => remoteGit('rev-parse', integrationRef);
    const publish = (confirmLease = async () => {}) => perform(delivery.job, alpha.config, {
      signal: AbortSignal.timeout(10_000), progress: () => {}, confirmLease,
    });
    // No visible PR does not mean the publisher owns an existing branch.
    await remoteGit('update-ref', integrationRef, initial);
    await assert.rejects(publish(), /approved integration/);
    assert.equal(await head(), initial);
    await remoteGit('update-ref', '-d', integrationRef, initial);
    let permissionChecks = 0;
    await assert.rejects(publish(async () => {
      if (++permissionChecks === 2) await remoteGit('update-ref', integrationRef, advanced);
    }), /integration branch changed/i);
    assert.equal(await head(), advanced);
    await remoteGit('update-ref', '-d', integrationRef, advanced);
    await assert.rejects(readFile(pr), { code: 'ENOENT' });

    // The first write gets the branch to GitHub. Subsequent attempts see
    // the same branch but no visible PR, as after an interrupted publish.
    let publishedHead: string | undefined;
    let visible = '';
    for (const mode of ['closed', 'wrong', 'ready', 'open']) {
      await writeFile(pr + '.response', mode);
      if (mode === 'open') {
        const result = completionSchemas.deliver.parse(await publish());
        const [record] = JSON.parse(await readFile(pr, 'utf8'));
        assert.equal(result.url, record.url);
        assert.equal(result.sha, record.headRefOid);
      } else {
        const error = mode === 'closed' ? /open pull request/ : mode === 'ready' ? /Expected a draft/ : /Could not confirm/;
        await assert.rejects(publish(), error);
      }
      publishedHead ??= await head();
      assert.equal(await head(), publishedHead);
      visible = await readFile(pr, 'utf8');
      await rm(pr);
    }
    await rm(pr + '.response');
    // An owner marked the earlier draft ready for review. It becomes
    // visible during checks and the runner must leave that choice alone.
    visible = JSON.stringify([{ ...JSON.parse(visible)[0], isDraft: false }]);
    permissionChecks = 0;
    const appeared = completionSchemas.deliver.parse(await publish(async () => {
      if (++permissionChecks === 2) await writeFile(pr, visible);
    }));
    assert.equal(appeared.sha, publishedHead);
    assert.equal(await readFile(pr, 'utf8'), visible);
    await rm(pr);
    const fault = await complete(alpha, delivery);
    assert.ok(!fault.ok && fault.error === 'Error: Open draft pull request failed (exit 1)', JSON.stringify(fault));
    assert.doesNotMatch(JSON.stringify([await view(), await replay()]), /Simulated lost GitHub response|private-check-output/);
    assert.equal((await view()).project.phase, 'blocked');
    assert.equal((await request(path + '/retry', { jobId: delivery.job.id, attempt: 0 })).status, 409);
    const blocked = (await ok<{ id: string; blocker?: { label: string } }[]>('/projects')).find(row => row.id === id);
    assert.equal(blocked?.blocker?.label, delivery.job.label);
    // Reading the PR after an ambiguous create must not turn skipped checks into a pass.
    const savedPr = await readFile(pr, 'utf8');
    const [opened] = JSON.parse(savedPr);
    const recover = (job = delivery.job, confirmLease = async () => {}) =>
      perform(job, alpha.config, { signal: AbortSignal.timeout(10_000), progress: () => {}, confirmLease });
    await assert.rejects(recover(failedCheck), { message: 'Verification check 1 failed (exit 17)' });
    const incomplete = structuredClone(delivery.job);
    incomplete.input.commits.pop();
    await assert.rejects(recover(incomplete), /approved integration/);
    // Swapping independent tasks leaves the final tree unchanged but gives a different history.
    const reordered = structuredClone(delivery.job);
    const commits = reordered.input.commits;
    [commits[0], commits[1]] = [commits[1], commits[0]];
    await assert.rejects(recover(reordered), /approved integration/);
    const changePr = (...rows: object[]) => writeFile(pr, JSON.stringify(rows.map(row => ({ ...opened, ...row }))));
    await changePr({ url: 'https://github.com/other/swarm/pull/1' });
    await assert.rejects(recover(), /repository or branch/);
    await changePr({ state: 'CLOSED' });
    await assert.rejects(recover(), /open pull request/);
    await changePr({ baseRefName: 'other' });
    await assert.rejects(recover(), /target branch/);
    await changePr({}, { url: 'https://github.com/fixture/swarm/pull/2' });
    await assert.rejects(recover(), /multiple pull requests/i);
    await changePr({ body: opened.body.replace(advanced, initial) });
    await assert.rejects(recover(), /verification record/);
    await changePr({ headRefOid: initial, body: opened.body.replace(opened.headRefOid, initial) });
    await assert.rejects(recover(), /integration branch changed/i);
    await writeFile(pr, savedPr);
    let confirmations = 0;
    await assert.rejects(recover(delivery.job, async () => {
      if (++confirmations === 2) await changePr({ state: 'CLOSED' });
    }), /open pull request/);
    await writeFile(pr, savedPr);
    await ok(path + '/retry', { jobId: delivery.job.id, attempt: delivery.job.attempt });
    await run(alpha, 'deliver');
    const delivered = await view();
    assert.equal(delivered.project.phase, 'delivered');
    assert.equal(delivered.project.delivery?.url, 'https://github.com/fixture/swarm/pull/1');
    assert.equal(delivered.project.delivery?.base, advanced);
    assert.equal(delivered.project.delivery?.sha, opened.headRefOid);
    assert.equal(await readFile(pr, 'utf8'), savedPr);
    assert.equal(delivered.project.budget?.used, 12, 'count the lost lease but exclude repository inspection and delivery');
    assert.equal(JSON.parse(await readFile(pr, 'utf8')).length, 1);
    assert.match(await git(['--git-dir=' + remote, 'show', integrationRef + ':swarm-demo/handoff.txt']), /first, second/);
    assert.equal(await git(['--git-dir=' + remote, 'rev-parse', 'refs/heads/main']), advanced);
    // A new run uses a separate review employee on beta. Repeated defects must stop at the owner.
    await ok(path + '/revise', { feedback: 'Recheck the deliverable with independent review.' });
    await run(alpha, 'inspect');
    await run(alpha, 'delegate');
    await run(beta, 'investigate');
    await run(alpha, 'investigate');
    await run(beta, 'investigate');
    await run(alpha, 'draft');
    await run(beta, 'critique');
    await run(alpha, 'revise');
    const revisionId = (await view()).revisions[0].id;
    assert.equal((await view()).project.budget?.used, 7);
    assert.equal((await request(path + '/budget', { generation: 1, previous: 30, attempts: 40 })).status, 409);
    const mira = await ok<{ id: string }>('/employees', { name: 'Mira', title: 'Reviewer' });
    const reviewer = { runnerId: beta.id, adapter: 'reference', employeeId: mira.id };
    assert.equal((await request(path + '/approve', { revisionId, review: { ...reviewer, runnerId: isolated.id } })).status, 422);
    const crew = await ok('/departments', { type: 'create',
      roster: { name: 'Shipping', director: mira.id, members: [mira.id, hire.id, employeeId] } });
    const department = { ...crew, attempts: 30, minutes: 20 };
    const people = [{ roleId: 'writer-a', employeeId: hire.id }, { roleId: 'writer-b', employeeId }];
    const startRun = { revisionId, review: reviewer, mailbox: destination, people, department };
    for (const [change, status] of [
      [{ department: { ...department, attempts: 45 } }, 409],
      [{ department: { ...department, version: 2 } }, 409],
      [{ department: { ...department, name: 'forged' } }, 422],
      [{ people: people.slice(1) }, 422], [{ review: undefined }, 422],
      [{ review: { ...reviewer, employeeId } }, 422],
      [{ people: [people[0], { roleId: 'writer-b', employeeId: mira.id }] }, 422],
    ] as const) {
      assert.equal((await request(path + '/approve', { ...startRun, ...change })).status, status);
      assert.equal((await view()).revisions[0].department, undefined);
    }
    await ok(path + '/approve', startRun);
    await ok('/departments', { type: 'archive', ...crew });
    assert.deepEqual((await view()).revisions[0].department,
      { ...department, name: 'Shipping', director: mira.id, directorName: 'Mira' });
    assert.equal((await view()).revisions[1].department, undefined);
    const independent = await next(beta, 'implement');
    assert.ok((await complete(beta, independent)).ok);
    // Implementation finished before the issue was even created. Neither issue
    // creation nor a lost submission response may dispatch the reviewer.
    assert.equal(await claim(beta), null);
    for (let i = 0; i < 4; i++) assert.ok(await flush());
    assert.equal(await claim(beta), null);
    missing = '';
    assert.ok(await flush());
    const lost = published.at(-1)!;
    assert.equal(lost.reviewAttempt, 1);
    assert.equal(lost.reconcile, false);
    assert.equal(await claim(beta), null);
    assert.deepEqual((await Promise.all([flush(), flush()])).sort(), [false, true]);
    assert.deepEqual(published.at(-1), { ...lost, reconcile: true });
    await run(beta, 'review');
    assert.equal(await claim(beta), null);
    assert.equal((await board()).find(item => item.key === revisionId + '/second')?.state, 'publishing');
    // Throttled reconciliation stays read-only.
    for (const sent of [true, false]) {
      let lookup: boolean | undefined;
      assert.ok(await flushPublication(db, { ...destination, async publish(item) {
        lookup = item.reconcile;
        throw limited(sent);
      } }, resumeAfterPublication));
      assert.equal(lookup, !sent);
      assert.equal(await flush(), false);
      await release();
    }
    assert.ok(await flush());
    assert.equal(published.at(-1)?.reviewAttempt, undefined);
    assert.match(published.at(-1)!.body, /Accepted by Mira/);
    assert.equal((await board()).find(item => item.key === revisionId + '/second')?.state, 'done');
    for (let round = 1; round <= 3; round++) {
      const broken = await next(alpha, 'implement');
      assert.equal(broken.job.input.task?.id, 'first');
      assert.equal(broken.job.attempt, round);
      broken.job.input.task!.title = 'Wrong title ' + round;
      assert.ok((await complete(alpha, broken)).ok);
      assert.equal(await claim(alpha), null);
      assert.equal(await claim(beta), null);
      const pendingReview = (await view()).threads?.find(row => row.taskId === 'first');
      assert.equal(pendingReview?.reviewAttempt, round);
      assert.equal(pendingReview?.recoveryId, null);
      assert.equal((await board()).find(item => item.key === revisionId + '/first')?.state, 'publishing');
      assert.ok(await flush());
      assert.equal(published.at(-1)?.reviewAttempt, round);
      assert.equal((await board()).find(item => item.key === revisionId + '/first')?.employeeId, mira.id);
      const inspect = await next(beta, 'review');
      assert.equal(inspect.job.input.employee?.id, mira.id);
      assert.ok(published.at(-1)!.body.includes('Commit ' + inspect.job.input.submission!.sha));
      assert.ok((await complete(beta, inspect)).ok);
      if (round === 3) {
        const escalated = await view();
        assert.equal(escalated.project.phase, 'blocked');
        assert.equal(escalated.project.budget?.used, 15, '7 planning, 4 implementation and 4 director review attempts');
        assert.match(escalated.jobs.find(item => item.id === inspect.job.id)?.error ?? '', /Two repairs exhausted/);
        const outcomes = runOutcomes(escalated.revisions[0], escalated.jobs)!;
        assert.equal(outcomes.delivery, undefined);
        assert.equal(outcomes.repeated, 1);
        const exhausted = outcomes.rows.find(row => row.status === 'Repairs exhausted')!;
        assert.equal(exhausted.passed, false);
        assert.equal(exhausted.decisions.length, 3);
        assert.equal((await request(path + '/retry', { jobId: inspect.job.id })).status, 409);
        assert.equal((await board()).find(item => item.key === revisionId + '/handoff')?.state, 'held');
        assert.equal(await claim(alpha), null);
        assert.equal(await claim(beta), null);
        assert.equal(escalated.jobs.filter(item => item.mode === 'deliver').length, 1);
      }
    }
    const report = await ok<StaffUsage>('/departments/usage');
    assert.equal(report.projects.find(p => p.id === id)?.used, 27);
    assert.equal(report.departments.find(d => d.id === crew.id)?.used, 8);
    assert.equal(report.employees.find(e => e.id === mira.id)?.used, 4);
    assert.equal(report.used, report.departments.reduce((sum, row) => sum + row.used, 0));
    assert.doesNotMatch(JSON.stringify(report), /Review evidence|private-check-output|fixture\/swarm|Write the first/);
    const last = await replay();
    const blockedFrame = last.checkpoints[last.events[0].frame!];
    assert.equal(blockedFrame.phase, 'blocked');
    assert.equal(blockedFrame.revision?.approved, true);
    assert.ok(blockedFrame.jobs.some(j => j.mode === 'implement' && j.attempt === 3 && j.sha));
    const original = await ok<HistoryPage>(path + '/history?before=' + (BigInt(opening.events[0].id) + 1n));
    assert.deepEqual(original, opening);
    await ok('/runners/' + beta.id + '/revoke', {});
    assert.equal((await request('/runner/claim', {}, beta.token)).status, 401);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    await db.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await admin.end();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(temp, { recursive: true, force: true });
  }
});
