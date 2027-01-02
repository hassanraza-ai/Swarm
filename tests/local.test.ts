import type { RetirementPreview } from '../src/shared/retirement.js';
import type { EmployeePolicy } from '../src/shared/employee-policy.js';
import { runOutcomes } from '../src/shared/outcomes.js';
import type { HistoryPage } from '../src/shared/history.js';
import { roomCards, summarizeCard, type CardSummary } from '../src/shared/cards.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { hire, manageEmployee } from '../src/server/employees.js';
import { copyPackage, verifyBackup } from '../src/server/recovery.js';
import { createApp } from '../src/server/app.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes, type Employee, type ProjectSetup, type RunnerJob, type TownHallPost } from '../src/shared/protocol.js';
import type { ProjectView } from '../src/shared/views.js';
import { checked } from '../src/runner/process.js';
import { startTownHall } from '../src/runner/town-hall.js';
import { post } from '../src/runner/poll.js';

const adapter = { name: 'reference', builtin: 'reference' as const };
const registration = { name: 'This computer', slots: 1, publisher: true, adapters: [{ name: adapter.name, modes: [...agentModes] }] };
type Claim = { job: RunnerJob; lease: string };

async function serve(root: string, runnerRoot: string, slots = 1) {
  const store = await LocalStore.open(root);
  const token = await store.setLocalRunner({ ...registration, slots });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  server.on('request', createApp(store, { origin }));
  async function request(path: string, body?: object, bearer?: string, unfriendlyOrigin?: string) {
    return fetch(origin + '/api/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: unfriendlyOrigin ?? origin, 'Content-Type': 'application/json',
        ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function call<T = unknown>(path: string, body?: object, bearer?: string): Promise<T> {
    const response = await request(path, body, bearer);
    const data = await response.json();
    assert.ok(response.ok, path + ' failed: ' + JSON.stringify(data));
    return data as T;
  }
  return {
    origin, token, call, request,
    claim: () => call<Claim | null>('/runner/claim', {}, token),
    config: { server: origin, workRoot: runnerRoot, publisher: true, slots, name: registration.name, adapters: [adapter] },
    close: async () => {
      await new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
      await store.stop();
    },
  };
}

test('local project views remain readable while another connection reserves the write slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-read-views-'));
  const store = await LocalStore.open(root);
  try {
    await store.setLocalRunner(registration);
    const id = await store.createProject({
      name: 'Reserved write fixture', repository: 'local', branch: 'main', objective: 'Exercise concurrent reads.',
      constraints: '', runnerIds: [localRunnerId], lead: { runnerId: localRunnerId, adapter: 'reference' },
      publisherId: localRunnerId,
    });
    const initial = await store.detail(id);
    const writer = new DatabaseSync(join(initial.project.packagePath!, 'project.sqlite'));
    try {
      writer.exec('BEGIN IMMEDIATE');
      assert.equal((await store.summaries()).find(item => item.id === id)?.name, initial.project.name);
      assert.deepEqual(await store.detail(id), initial);
    } finally {
      writer.close();
    }
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('a .swarm package carries source and planning history to a fresh installation and delivers locally', { timeout: 60_000 }, async () => {
  const { perform } = await import(new URL('../dist/runner/git.js', import.meta.url).href) as typeof import('../src/runner/git.js');
  const root = await mkdtemp(join(tmpdir(), 'swarm-portable-'));
  let app = await serve(join(root, 'first-install'), join(root, 'runner-one'));
  try {
    const setup: ProjectSetup = {
      name: 'Portable notes', repository: 'local', branch: 'main', objective: 'Deliver the portable notes fixture.',
      constraints: 'Use the reference adapter for the demonstration.',
      runnerIds: [localRunnerId], lead: { runnerId: localRunnerId, adapter: 'reference' }, publisherId: localRunnerId,
    };
    const crossOrigin = await app.request('/projects', setup, undefined, 'https://other.example');
    assert.equal(crossOrigin.status, 403);
    const { id } = await app.call<{ id: string }>('/projects', setup);
    const path = '/projects/' + id;
    const view = () => app.call<ProjectView>(path);
    const opening = await app.call<{ id: string }>(path + '/town-hall', { text: 'Record the Git evidence in the handoff.' });

    async function run(mode: RunnerJob['mode'], claim?: Claim) {
      const item = claim ?? await app.claim();
      assert.ok(item, 'No queued job for ' + mode);
      assert.equal(item.job.mode, mode);
      assert.equal(item.job.project.id, id);
      assert.ok(item.job.project.localRepository?.endsWith('repository'));
      const job = '/runner/jobs/' + item.job.id;
      if (mode === 'delegate' && !item.job.input.decisions.length) {
        assert.ok(item.job.input.discussion?.some(post => post.id === opening.id && post.kind === 'owner'));
        assert.equal((await app.request(job + '/message', {
          lease: item.lease, text: 'Unrelated reply', replyTo: item.job.id,
        }, app.token)).status, 422);
        await app.call(job + '/message', {
          lease: item.lease, text: 'I will keep the Git evidence with the project.', replyTo: opening.id,
        }, app.token);
      }
      if (mode === 'investigate') assert.ok(item.job.input.discussion?.some(post =>
        post.kind === 'agent' && post.replyTo === opening.id && post.role === 'Project lead'));
      const result = await perform(item.job, app.config, {
        signal: AbortSignal.timeout(10_000), progress: () => {},
        confirmLease: async () => { await app.call(job + '/heartbeat', { lease: item.lease }, app.token); },
      });
      await app.call(job + '/complete', { lease: item.lease, ok: true, result }, app.token);
      if (mode === 'delegate') assert.equal((await app.request(job + '/message',
        { lease: item.lease, text: 'Stale runner message' }, app.token)).status, 409);
      return item.job;
    }
    await run('inspect');
    await run('delegate');
    const question = await view();
    assert.equal(question.project.phase, 'owner_input');
    await app.call(path + '/answer', { questionJob: question.project.questionJob, answer: 'Yes' });
    await run('delegate');
    await run('investigate');
    await run('investigate');
    await run('investigate');
    await run('draft');
    await run('critique');
    await run('revise');
    const first = await view();
    const packagePath = first.project.packagePath!;
    assert.match(packagePath, /\.swarm$/);
    assert.equal(first.project.phase, 'review');
    assert.match(await readFile(join(packagePath, 'START_HERE.md'), 'utf8'), /awaiting approval/);
    assert.match(await readFile(join(packagePath, 'history.jsonl'), 'utf8'), /Completed Critique draft independently/);

    const retiredAuth = app.token;
    await app.close();
    const backup = join(root, 'plan-backup');
    const saved = await copyPackage('backup', packagePath, backup);
    assert.equal(saved.id, id);
    assert.equal(saved.revisions, first.revisions.length);
    assert.equal(saved.discussion, first.discussion.length);
    assert.equal(saved.decisions, first.project.decisions.length);
    const { path: copied, digest } = await copyPackage('restore', backup, join(root, 'recovered'));
    assert.equal(digest, saved.digest);
    app = await serve(join(root, 'fresh-install'), join(root, 'runner-two'));
    const { id: restored } = await app.call<{ id: string }>('/projects/open', { path: copied });
    assert.equal(restored, id);
    assert.equal((await app.request('/runner/claim', {}, retiredAuth)).status, 401);
    const afterOpen = await view();
    assert.equal(afterOpen.project.packagePath, copied);
    assert.deepEqual(afterOpen.project.decisions, first.project.decisions);
    assert.deepEqual(afterOpen.revisions, first.revisions);
    assert.deepEqual(afterOpen.discussion, first.discussion);
    assert.match(await readFile(join(copied, 'town-hall.jsonl'), 'utf8'), /I will keep the Git evidence/);
    assert.match(await readFile(join(copied, 'START_HERE.md'), 'utf8'), /## Town Hall/);
    const atlas = await app.call<{ id: string }>('/employees', { name: 'Atlas', title: 'Writer' });
    const people = [{ roleId: 'writer-a', employeeId: atlas.id }];
    const revisionId = first.revisions[0].id;
    assert.equal((await app.request(path + '/approve', { revisionId, people: [...people, ...people] })).status, 422);
    assert.deepEqual((await view()).assignments, []);
    const mira = await app.call<{ id: string }>('/employees', { name: 'Mira', title: 'Reviewer' });
    const review = { employeeId: mira.id, runnerId: localRunnerId, adapter: 'reference' };
    assert.equal((await app.request(path + '/approve', { revisionId, people, review: { ...review, employeeId: atlas.id } })).status, 422);
    assert.equal((await app.request(path + '/approve', { revisionId, people, review: { ...review, adapter: 'absent' } })).status, 422);
    await app.call(path + '/approve', { revisionId, people, review });
    assert.equal((await view()).assignments?.[0].name, 'Atlas');
    // The company board and the room/desk selectors must agree even as a
    // task changes hands. Compare the JSON shape visible to each client.
    async function compareBoards(detail: ProjectView) {
      const company = (await app.call<CardSummary[]>('/board')).filter(card => card.projectId === id);
      const room = roomCards(detail).map(card => ({ ...summarizeCard(card), generation: detail.project.generation }));
      assert.deepEqual(company, JSON.parse(JSON.stringify(room)));
      assert.equal(new Set(company.map(card => card.key)).size, company.length);
      return company;
    }
    const board = await compareBoards(await view());
    assert.equal(board.length, 3);
    assert.equal(board.find(card => card.key === revisionId + '/first')?.employeeId, atlas.id);
    assert.ok(board.every(card => card.projectId === id && !('task' in card) && !('job' in card)));
    assert.ok(!JSON.stringify(board).includes('I will keep the Git evidence'));
    const interrupted = await app.claim();
    assert.ok(interrupted);
    assert.equal(interrupted.job.mode, 'implement');
    await app.close();
    app = await serve(join(root, 'fresh-install'), join(root, 'runner-three'), 2);
    assert.equal((await app.call<{ id: string }[]>('/employees'))[0].id, atlas.id);
    const asking = await app.claim();
    const answering = await app.claim();
    assert.ok(asking?.job.liveDiscussion && answering?.job.liveDiscussion);
    const { id: otherId } = await app.call<{ id: string }>('/projects', { ...setup, name: 'Separate project' });
    const other = await app.call<{ id: string }>('/projects/' + otherId + '/town-hall', { text: 'Different project' });
    await app.call('/projects/' + otherId + '/cancel', {});
    const shutdown = new AbortController();
    const relays: Awaited<ReturnType<typeof startTownHall>>[] = [];
    async function connect(item: Claim) {
      const endpoint = 'jobs/' + item.job.id + '/';
      const relay = await startTownHall({
        read: (after, signal) => post(app.config, endpoint + 'discussion', { lease: item.lease, after }, app.token, signal),
        post: (message, signal) => post(app.config, endpoint + 'message', { lease: item.lease, ...message }, app.token, signal),
      }, shutdown.signal);
      relays.push(relay);
      return (path: string, body: object, bearer = relay.connection.token) => fetch(relay.connection.url + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
    }
    let firstTwo: RunnerJob[];
    try {
      const scout = await connect(asking);
      const reviewer = await connect(answering);
      const mcp = async (method: string, params: object) => {
        const response = await scout('/mcp', { jsonrpc: '2.0', id: 1, method, params });
        assert.equal(response.status, 200);
        const { result, error } = await response.json();
        assert.ok(result && !error && !result.isError, JSON.stringify(error ?? result));
        return result;
      };
      assert.equal((await mcp('initialize', { protocolVersion: '2025-11-25' })).protocolVersion, '2025-11-25');
      assert.deepEqual((await mcp('tools/list', {})).tools.map((tool: { name: string }) => tool.name),
        ['read_messages', 'post_message']);
      assert.equal((await reviewer('/messages', {}, 'invalid')).status, 401);
      assert.equal((await reviewer('/messages', { after: other.id })).status, 422);
      const secret = relays[1].connection.token;
      const echoed = await reviewer('/post', { text: 'Bearer ' + secret });
      assert.equal(echoed.status, 422);
      assert.ok(!(await echoed.text()).includes(secret));
      const { posts: initial } = await (await reviewer('/messages', {})).json() as { posts: TownHallPost[] };
      assert.ok(!initial.some(entry => entry.id === other.id || entry.text.includes(secret)));
      const questionWait = reviewer('/messages', { after: initial.at(-1)?.id, waitSeconds: 4 });
      const { id: questionId } = (await mcp('tools/call', {
        name: 'post_message', arguments: { text: 'Which signal should mark a passing check?' },
      })).structuredContent;
      const { posts: questions } = await (await questionWait).json() as { posts: TownHallPost[] };
      assert.ok(questions.some(entry => entry.id === questionId && entry.jobId === asking.job.id));
      const replyWait = mcp('tools/call', { name: 'read_messages', arguments: { after: questionId, waitSeconds: 4 } });
      const written = await reviewer('/post', { text: 'Use GREEN-LIGHT.', replyTo: questionId });
      assert.equal(written.status, 201);
      const { id: replyId } = await written.json();
      const { posts: replies } = (await replyWait).structuredContent as { posts: TownHallPost[] };
      assert.ok(replies.some(entry => entry.id === replyId && entry.replyTo === questionId && entry.jobId === answering.job.id));
      const liveView = await view();
      for (const job of [asking, answering]) assert.equal(liveView.jobs.find(row => row.id === job.job.id)?.status, 'running');
      const meetings = path + '/meetings';
      const role = asking.job.input.task!.role;
      const start = { type: 'start', roles: [role, '$reviewer'], revisionId, previous: 0, agenda: 'Agree on passing signal',
        artifact: 'Signal and justification', minutes: 5, rounds: 2 };
      for (const invalid of [{ roles: ['invented'] }, { roles: [role, role] }, { minutes: 61 }, { rounds: 4 },
        { artifact: '  ' }, { minutes: 0 }, { agenda: '' }, { roles: [] }]) {
        assert.equal((await app.request(meetings, { ...start, ...invalid })).status, 422);
      }
      await app.call(meetings, start);
      assert.equal((await app.request(meetings, start)).status, 409);
      const opened = (await view()).meetings![0];
      assert.equal(opened.state, 'open');
      const root = opened.rounds[0].postId;
      assert.equal((await app.request('/projects/' + otherId + '/meetings/1')).status, 404);
      const input = { text: 'Use GREEN-LIGHT.', replyTo: root };
      assert.equal((await reviewer('/post', input)).status, 403);
      assert.equal((await app.request(path + '/town-hall', input)).status, 403);
      const post = (await mcp('tools/call', { name: 'post_message', arguments: input })).structuredContent;
      assert.equal((await scout('/post', input)).status, 409);
      assert.equal((await scout('/post', { ...input, replyTo: post.id })).status, 409);
      const next = { type: 'next', meetingId: opened.id, version: opened.version, prompt: 'Which file?' };
      assert.equal((await app.request(meetings, next)).status, 409);
      await app.call(meetings, { ...next, version: 2 });
      assert.equal((await scout('/post', input)).status, 409);
      const second = (await view()).meetings![0];
      assert.equal(second.rounds[0].replies[0].jobId, asking.job.id);
      assert.equal(second.rounds[0].replies[0].role, role);
      assert.equal(second.deadline, opened.deadline);
      assert.equal((await app.request(meetings, { ...next, version: 3 })).status, 409);
      const current = second.rounds[1].postId;
      assert.equal((await scout('/post', { text: 'Use handoff.txt', replyTo: current })).status, 201);
      const finish = { type: 'decide', meetingId: opened.id, version: 4, task: 'handoff', responsible: role,
        dissent: 'Writer raised a portability concern', decision: 'Use the file', evidence: 'GREEN-LIGHT' };
      for (const invalid of [{ responsible: 'invented' }, { task: 'other' }, { dissent: ' ' }]) {
        assert.equal((await app.request(meetings, { ...finish, ...invalid })).status, 422);
      }
      await app.call(meetings, finish);
      assert.equal((await app.request(meetings, finish)).status, 409);
      assert.equal((await scout('/post', { ...input, replyTo: current })).status, 409);
      const closed = await view();
      assert.equal(closed.meetings![0].state, 'decided');
      assert.deepEqual(closed.jobs, liveView.jobs);
      assert.deepEqual(closed.project.decisions, liveView.project.decisions);
      assert.equal(closed.discussion.filter(post => post.meetingId === opened.id).length, 5);
      await app.call(meetings, { ...start, previous: 1 });
      assert.deepEqual(await app.call(meetings + '/1'), closed.meetings![0]);
      // Introduce a real defect in one worktree while keeping the approved contract unchanged.
      asking.job.input.task!.title = 'Outdated brief';
      firstTwo = [await run('implement', asking), await run('implement', answering)];
      assert.equal((await reviewer('/messages', {})).status, 409);
    } finally {
      shutdown.abort();
      await Promise.all(relays.map(relay => relay.close()));
    }
    assert.equal(firstTwo.find(job => job.id === interrupted.job.id)?.attempt, interrupted.job.attempt + 1);
    const pendingReview = await compareBoards(await view());
    assert.equal(pendingReview.filter(card => card.employeeId === mira.id && card.desk === '$reviewer').length, 2);
    assert.equal(pendingReview.find(card => card.key.endsWith('/handoff'))?.state, 'waiting');
    const check = await app.claim();
    assert.ok(check && check.job.mode === 'review');
    assert.equal(check.job.input.employee?.id, mira.id);
    assert.equal(await app.claim(), null, 'a reviewer cannot inspect two tasks at once');
    const complete = '/runner/jobs/' + check.job.id + '/complete';
    const criterion = { passed: true, evidence: 'Fixture' };
    for (const invalid of [
      { sha: '0'.repeat(40), criteria: [criterion] },
      { sha: check.job.input.submission!.sha, criteria: [criterion, criterion] },
    ]) assert.equal((await app.request(complete, { lease: check.lease, ok: true, result: invalid }, app.token)).status, 422);
    await run('review', check);
    assert.equal((await app.request(complete, { lease: check.lease, ok: true, result: {} }, app.token)).status, 409);
    const nextClaim = await app.claim();
    assert.ok(nextClaim);
    // The repair may already be eligible while the independent task awaits review.
    if (nextClaim.job.mode === 'review') await run('review', nextClaim);
    const changedKey = revisionId + '/' + asking.job.input.task!.id;
    const returned = (await compareBoards(await view())).find(card => card.key === changedKey);
    assert.equal(returned?.desk, asking.job.input.task!.role);
    assert.equal(returned?.state, nextClaim.job.mode === 'implement' ? 'running' : 'queued');
    const repair = await run('implement', nextClaim.job.mode === 'implement' ? nextClaim : undefined);
    if (nextClaim.job.mode === 'implement') await run('review');
    assert.equal(repair.id, asking.job.id);
    assert.equal(repair.attempt, asking.job.attempt + 1);
    assert.match(repair.input.repair!.assessment.criteria[0].evidence, /Restore the approved title/);
    const resubmitted = (await compareBoards(await view())).find(card => card.key === changedKey);
    assert.equal(resubmitted?.employeeId, mira.id);
    assert.equal(resubmitted?.desk, '$reviewer');
    const repaired = await run('review');
    assert.notEqual(repaired.input.submission!.sha, repair.input.repair!.submission.sha);
    const dependent = await run('implement');
    assert.equal(dependent.input.commits.find(item => item.task === repair.input.task!.id)?.sha, repaired.input.submission!.sha);
    assert.equal(dependent.input.employee?.id, atlas.id);
    assert.deepEqual(dependent.input.commits.map(commit => commit.task), ['first', 'second']);
    await run('review');
    // Simulate an interrupted delivery between publishing the local branch
    // and completing the lease. The replacement runner has an empty cache.
    const interruptedDelivery = await app.claim();
    assert.ok(interruptedDelivery && interruptedDelivery.job.mode === 'deliver');
    const firstPublish = await perform(interruptedDelivery.job,
      { ...app.config, workRoot: join(root, 'interrupted-publisher') }, {
        signal: AbortSignal.timeout(10_000), progress: () => {},
        confirmLease: async () => { await app.call('/runner/jobs/' + interruptedDelivery.job.id + '/heartbeat',
          { lease: interruptedDelivery.lease }, app.token); },
      });
    const delivery = await run('deliver', interruptedDelivery);
    assert.equal(delivery.input.reviewedBase, first.project.base);
    const delivered = await view();
    assert.deepEqual(delivered.project.delivery, firstPublish);
    assert.equal(delivered.jobs.filter(job => job.mode === 'review').length, 4);
    const outcomes = runOutcomes(delivered.revisions[0], delivered.jobs)!;
    assert.equal(outcomes.reviewed, 3);
    assert.equal(outcomes.passed, 3);
    assert.equal(outcomes.firstPass, 2);
    assert.equal(outcomes.repeated, 1);
    assert.equal(outcomes.delivery?.sha, delivered.project.delivery?.sha);
    assert.deepEqual(outcomes.rows.find(row => row.task.id === repair.input.task!.id)?.decisions.map(d => d.sha),
      [repair.input.repair!.submission.sha, repaired.input.submission!.sha]);
    for (const commit of [repair.input.repair!.submission, repaired.input.submission!]) {
      assert.ok(delivered.discussion.some(post => post.jobId === asking.job.id && post.text.includes(commit.sha.slice(0, 12))));
    }
    assert.equal(delivered.discussion.filter(post => post.author === 'Mira' && post.role === 'Task reviewer').length, 4);
    assert.equal(delivered.project.phase, 'delivered');
    assert.equal(delivered.project.delivery?.url, null);
    assert.ok(delivered.project.delivery?.branch);
    assert.ok(delivered.discussion.some(post => post.kind === 'agent' && post.role === 'Writer 1' && post.author === 'Atlas' && post.text.includes('handoff.txt')));
    const done = await compareBoards(delivered);
    assert.deepEqual(done.map(card => card.key), board.map(card => card.key));
    assert.ok(done.every(card => card.state === 'done'));
    assert.equal(done.find(card => card.key === changedKey)?.attempt, repair.attempt);
    await app.call(path + '/apply', {});
    await app.call(path + '/apply', {});
    assert.equal((await view()).project.delivery?.applied, true);
    assert.match(await readFile(join(copied, 'repository', 'swarm-demo', 'handoff.txt'), 'utf8'), /first, second/);
    const file = JSON.parse(await readFile(join(copied, 'project.json'), 'utf8'));
    assert.equal(file.project.delivery.applied, true);
    assert.equal(file.meetings[1].outcome.dissent, 'Writer raised a portability concern');
    assert.equal(file.meetings[1].outcome.decision, 'Use the file');
    assert.equal(file.meetings[1].outcome.task, 'handoff');
    assert.ok(file.jobs.find((job: { taskId: string }) => job.taskId === 'handoff')?.input?.commits?.length === 2);
    assert.match(await readFile(join(copied, 'START_HERE.md'), 'utf8'), /Verified delivery/);
    const ref = await checked('git', ['rev-parse', 'HEAD'], 'Inspect applied commit', { cwd: join(copied, 'repository') });
    assert.equal(ref, delivered.project.delivery?.sha);
    await app.call(path + '/revise', { feedback: 'Plan the follow-up work.', setup: { ...setup, objective: 'Plan a second run.' } });
    assert.equal((await view()).project.generation, 2);
    assert.match(await readFile(join(copied, 'history.jsonl'), 'utf8'), /Deliver the portable notes fixture/);
    assert.match(await readFile(join(copied, 'START_HERE.md'), 'utf8'), /Plan a second run/);
    // Cross a run boundary and replay the complete prior run. The declined
    // commit remains in the record, but only the repair reaches delivery.
    async function firstRun() {
      const entries = [];
      let before: string | undefined;
      do {
        const page: HistoryPage = await app.call(path + '/history' + (before ? '?before=' + before : ''));
        for (const event of page.events) {
          if (event.generation !== 1) continue;
          assert.ok(event.frame && page.checkpoints[event.frame]);
          entries.push({ event, frame: page.checkpoints[event.frame] });
        }
        before = page.before;
      } while (before);
      return entries.reverse();
    }
    const record = await firstRun();
    assert.ok(record.length > 24);
    assert.equal(new Set(record.map(item => item.event.id)).size, record.length);
    const rejected = repair.input.repair!.submission;
    const accepted = repaired.input.submission!;
    const order = [
      record.findIndex(({ frame }) => frame.jobs.some(job => job.mode === 'delegate' && job.status === 'done')),
      record.findIndex(({ event }) => event.message === 'Owner approved revision ' + board[0].revision),
      record.findIndex(({ event }) => event.message.startsWith('Mira rejected ' + rejected.task + ' at ' + rejected.sha.slice(0, 12))),
      record.findIndex(({ event }) => event.message === 'Mira accepted ' + accepted.task + ' at ' + accepted.sha),
      record.findIndex(({ event }) => event.message === 'Verified local branch is ready'),
    ];
    assert.ok(order.every((index, i) => index >= 0 && (!i || index > order[i - 1])), JSON.stringify(order));
    const declined = record[order[2]].frame;
    assert.equal(declined.jobs.find(job => job.id === repair.id)?.status, 'queued');
    assert.equal(declined.jobs.find(job => job.id === repair.id)?.sha, null);
    assert.ok(declined.jobs.some(job => job.mode === 'review' && job.employee === 'Mira' && job.sha === rejected.sha));
    const final = record[order[4]].frame;
    assert.equal(final.phase, 'delivered');
    assert.equal(final.delivered, ref);
    assert.equal(final.revision?.approved, true);
    assert.equal(final.jobs.find(job => job.id === repair.id)?.sha, accepted.sha);
    assert.equal(final.jobs.filter(job => job.mode === 'review' && job.status === 'done' && job.employee === 'Mira').length, 4);
    assert.deepEqual(delivery.input.commits.filter(commit => commit.task === accepted.task).map(commit => commit.sha), [accepted.sha]);
    assert.deepEqual([...new Set(record.map(({ frame }) => frame.delivered).filter(Boolean))], [ref]);
    const followUp = await view();
    await app.close();
    const next = await copyPackage('backup', copied, join(root, 'follow-up'));
    assert.equal(next.head, ref);
    // Integration can reproduce the handoff commit exactly when both cherry-picks
    // happen within one second. Verify the actual objects, including the rejected one.
    const expected = new Set([first.project.base!, repair.input.repair!.submission.sha,
      ...delivery.input.commits.map(commit => commit.sha), ref]);
    assert.equal(next.recordedCommits, expected.size);
    const recovered = await copyPackage('restore', next.path, join(root, 'fresh-copy'));
    const types = await checked('git', ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
      'Check all restored commits', { cwd: join(recovered.path, 'repository'), input: [...expected].join('\n') + '\n' });
    assert.deepEqual(types.split('\n'), [...expected].map(sha => sha + ' commit'));
    app = await serve(join(root, 'last-install'), join(root, 'runner-four'));
    await app.call('/projects/open', { path: recovered.path });
    const reopened = await view();
    assert.deepEqual(reopened.revisions, followUp.revisions);
    assert.equal(reopened.meetings![0].state, 'superseded');
    assert.deepEqual(await app.call(path + '/meetings/1'), file.meetings[1]);
    assert.deepEqual(reopened.project.decisions, followUp.project.decisions);
    assert.deepEqual(reopened.discussion, followUp.discussion);
    assert.deepEqual(reopened.jobs, followUp.jobs);
    assert.deepEqual(reopened.events, followUp.events);
    assert.deepEqual(await firstRun(), record);
    assert.equal((await verifyBackup(backup)).digest, saved.digest);
    assert.equal((await verifyBackup(next.path)).digest, next.digest);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('a GitHub-backed package archives planning and recovers a rejected submission after restart', {
  skip: process.platform === 'win32', timeout: 25_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-source-archive-'));
  const seed = join(root, 'seed');
  const remote = join(root, 'remote.git');
  const gitConfig = join(root, 'gitconfig');
  const previousConfig = process.env.GIT_CONFIG_GLOBAL;
  let app: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    await mkdir(seed);
    const git = (args: string[], cwd = seed) => checked('git', args, 'Prepare fixture repository', { cwd });
    const commit = () => git(['-c', 'user.name=Swarm Test', '-c', 'user.email=swarm@example.test',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Fixture commit']);
    await git(['init', '-b', 'main']);
    await commit();
    await git(['clone', '--bare', seed, remote]);
    await git(['config', '--file', gitConfig, 'url.' + remote + '.insteadOf', 'https://github.com/fixture/archive']);
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    app = await serve(join(root, 'installation'), join(root, 'runner'));
    const { code } = await app.call<{ code: string }>('/enrollment-codes', {});
    const remoteRunner = await app.call<{ id: string; token: string }>('/runner/enroll', {
      code, registration: { ...registration, name: 'Remote computer' },
    });
    const { id } = await app.call<{ id: string }>('/projects', {
      name: 'Remote archive', repository: 'https://github.com/fixture/archive', branch: 'main',
      objective: 'Preserve source for an incoming agent', constraints: '',
      runnerIds: [remoteRunner.id], lead: { runnerId: remoteRunner.id, adapter: 'reference' },
      publisherId: remoteRunner.id,
    });
    const view = await app.call<ProjectView>('/projects/' + id);
    const checkout = join(view.project.packagePath!, 'repository');
    await writeFile(join(seed, 'evidence.txt'), 'Created after project import\n');
    await git(['add', 'evidence.txt']);
    await commit();
    const sha = await git(['rev-parse', 'HEAD']);
    await git(['push', remote, 'main']);
    const item = await app.call<Claim>('/runner/claim', {}, remoteRunner.token);
    assert.equal(item.job.mode, 'inspect');
    assert.equal(item.job.project.localRepository, undefined);
    assert.equal(await app.claim(), null);
    await app.call('/runner/jobs/' + item.job.id + '/complete',
      { lease: item.lease, ok: true, result: { sha } }, remoteRunner.token);
    let archived = '';
    for (let attempt = 0; attempt < 40 && !archived; attempt++) {
      archived = await git(['for-each-ref', '--format=%(objectname)', 'refs/swarm/archive/' + sha], checkout);
      if (!archived) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(archived, sha);
    assert.equal(await git(['show', sha + ':evidence.txt'], checkout), 'Created after project import');

    // Complete a small plan. The simulated remote runner can see the rejected
    // submission before the coordinator's Git mirror catches up.
    const complete = async (mode: string, result: object) => {
      const claim = await app!.call<Claim>('/runner/claim', {}, remoteRunner.token);
      assert.equal(claim.job.mode, mode);
      await app!.call('/runner/jobs/' + claim.job.id + '/complete',
        { lease: claim.lease, ok: true, result }, remoteRunner.token);
    };
    const agent = { runnerId: remoteRunner.id, adapter: 'reference' };
    const plan = { summary: 'Review evidence', teams: [{ id: 'dev', name: 'Dev', mission: 'Build' }],
      roles: [{ id: 'author', team: 'dev', title: 'Author', agent }],
      tasks: [{ id: 'notes', role: 'author', title: 'Notes', instructions: 'Write notes', dependsOn: [], acceptance: ['Checked'] }],
      checks: [{ executable: 'node', args: ['--version'] }] };
    await complete('delegate', { question: null, investigations: ['architecture', 'implementation', 'verification']
      .map(focus => ({ focus, brief: 'Inspect' })) });
    for (let i = 0; i < 3; i++) await complete('investigate', { summary: 'Inspected', findings: [] });
    await complete('draft', { plan, question: null });
    await complete('critique', { summary: 'Ready', findings: [] });
    await complete('revise', { plan, question: null });
    const revisionId = (await app.call<ProjectView>('/projects/' + id)).revisions[0].id;
    const person = await app.call<{ id: string }>('/employees', { name: 'Mira', title: 'Reviewer' });
    await app.call('/projects/' + id + '/approve', { revisionId, review: { ...agent, employeeId: person.id } });
    await writeFile(join(seed, 'notes.txt'), 'Needs review\n');
    await git(['add', 'notes.txt']);
    await commit();
    const rejected = await git(['rev-parse', 'HEAD']);
    const ref = 'swarm/' + id + '/1/notes/1';
    await complete('implement', { task: 'notes', ref, sha: rejected, summary: 'Draft', checks: [] });
    await complete('review', { sha: rejected, criteria: [{ passed: false, evidence: 'Missing evidence' }] });
    const repair = (await app.call<ProjectView>('/projects/' + id)).jobs.find(job => job.mode === 'implement');
    assert.equal(repair?.status, 'queued');
    assert.equal(repair?.result, null);
    await app.close();
    app = undefined;
    const backup = join(root, 'archive');
    await assert.rejects(copyPackage('backup', view.project.packagePath!, backup), /recorded commit/);
    await git(['push', remote, 'HEAD:refs/heads/' + ref]);
    app = await serve(join(root, 'installation'), join(root, 'runner'));
    const recovered = 'refs/swarm/archive/' + rejected;
    for (let i = 0; i < 40 && !await git(['for-each-ref', '--format=%(objectname)', recovered], checkout); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(await git(['for-each-ref', '--format=%(objectname)', recovered], checkout), rejected);
    await app.close();
    app = undefined;
    assert.equal((await copyPackage('backup', view.project.packagePath!, backup)).recordedCommits, 2);
  } finally {
    if (app) await app.close();
    if (previousConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previousConfig;
    await rm(root, { recursive: true, force: true });
  }
});

test('a shared employee cannot claim a second project until the first job releases its slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-capacity-'));
  const store = await LocalStore.open(root);
  try {
    const token = await store.setLocalRunner({ ...registration, slots: 3 });
    const employee = await store.transaction('catalog', db => hire(db, { name: 'Atlas', title: 'Developer', managerId: null }));
    const pause = (paused: boolean) => store.transaction('catalog', db => manageEmployee(db, employee.id, { type: 'pause', paused }));
    for (const name of ['Website', 'Research']) {
      const project = await store.createProject({ name, repository: 'local', branch: 'main', objective: 'Test capacity',
        constraints: '', runnerIds: [localRunnerId], lead: { runnerId: localRunnerId, adapter: 'reference' },
        publisherId: localRunnerId });
      await store.transaction({ project }, async db => {
        await db.query("UPDATE projects SET phase='executing'");
        await db.query("UPDATE jobs SET mode='implement',adapter='reference',input=$1", [{ employee }]);
      });
    }
    const initial = await store.previewEmployee(employee.id);
    assert.deepEqual(initial.assignments.map(job => job.projectName).sort(), ['Research', 'Website']);
    assert.ok(initial.assignments.every(job => job.status === 'queued'));
    assert.doesNotMatch(JSON.stringify(initial), /Test capacity|"(employee|input|lease|repository)":/);
    const confirm = (paused: boolean, preview: string) =>
      store.manageEmployee(employee.id, { type: 'pause', paused, preview });
    await confirm(true, initial.preview);
    assert.equal(await store.claim(token), null);
    await pause(false);
    await assert.rejects(confirm(true, initial.preview), /changed/);
    const beforeClaim = await store.previewEmployee(employee.id);
    const first = await store.claim(token);
    assert.ok(first);
    assert.equal(first.job.input.employee?.id, employee.id);
    assert.equal(await store.claim(token), null);
    await assert.rejects(confirm(true, beforeClaim.preview), /changed/);
    const active = await store.previewEmployee(employee.id);
    assert.deepEqual(active.assignments.map(job => job.status), ['running', 'queued']);
    assert.equal(active.assignments[0].id, first.job.id);
    await confirm(true, active.preview);
    const draining = await store.previewEmployee(employee.id);
    assert.equal(draining.paused, true);
    assert.equal((await store.detail(first.job.project.id)).jobs[0].status, 'running');
    await store.transaction({ project: first.job.project.id }, db => db.query("UPDATE jobs SET status='cancelled'"));
    assert.equal(await store.claim(token), null);
    await assert.rejects(confirm(false, draining.preview), /changed/);
    await confirm(false, (await store.previewEmployee(employee.id)).preview);
    const next = await store.claim(token);
    assert.ok(next);
    assert.notEqual(next.job.project.id, first.job.project.id);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('pairing requires review and matching proof, tolerates repeated confirmation and respects revocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-pair-'));
  const app = await serve(root, join(root, 'runner'));
  try {
    const config = { ...registration, name: 'Second laptop', slots: 2 };
    const pair = () => app.call<{ code: string; proof: string }>('/runner/pair', config);
    const { code, proof } = await pair();
    const formatted = code.toLowerCase().match(/.{4}/g)!.join('-');
    assert.equal((await app.request('/runner/claim', {}, proof)).status, 401);
    assert.equal((await app.request('/runner/pair/confirm', {}, app.token)).status, 401);
    assert.deepEqual(await app.call('/runner/pair/confirm', {}, proof), { status: 'pending' });
    const preview = await app.call<{ id: string; registration: unknown }>('/pairings/preview', { code: formatted });
    assert.deepEqual(preview.registration, config);
    assert.ok(!JSON.stringify(preview).includes(proof));
    const decision = '/pairings/' + preview.id + '/decision';
    assert.equal((await app.request(decision, { approve: true }, undefined, 'https://other.example')).status, 403);
    await app.call(decision, { approve: true });
    assert.equal((await app.request(decision, { approve: true })).status, 409);
    assert.equal((await app.request('/pairings/preview', { code })).status, 404);
    const results = await Promise.all([1, 2].map(() => app.call('/runner/pair/confirm', {}, proof)));
    assert.deepEqual(results, Array(2).fill({ id: preview.id, status: 'paired' }));
    const runners = await app.call<{ id: string }[]>('/runners');
    assert.equal(runners.filter(row => row.id === preview.id).length, 1);
    assert.equal((await app.request('/runner/claim', {}, proof)).status, 200);
    await app.call('/runners/' + preview.id + '/revoke', {});
    assert.equal((await app.request('/runner/claim', {}, proof)).status, 401);
    assert.equal((await app.request('/runner/pair/confirm', {}, proof)).status, 403);
    const other = await pair();
    const denied = await app.call<{ id: string }>('/pairings/preview', { code: other.code });
    await app.call('/pairings/' + denied.id + '/decision', { approve: false });
    assert.equal((await app.request('/runner/pair/confirm', {}, other.proof)).status, 403);
    const expired = await pair();
    const db = new DatabaseSync(join(root, 'catalog.sqlite'));
    try { db.exec("UPDATE device_pairings SET expires_at='2000-01-01T00:00:00.000Z'"); }
    finally { db.close(); }
    assert.equal((await app.request('/pairings/preview', { code: expired.code })).status, 404);
    assert.equal((await app.request('/runner/pair/confirm', {}, expired.proof)).status, 401);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('reporting changes reject cycles and preserve a single pause event across restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-directory-'));
  let app = await serve(root, join(root, 'runner'));
  try {
    const add = (name: string, managerId?: string) => app.call<{ id: string }>('/employees', { name, title: 'Agent', managerId });
    const a = await add('Director'), b = await add('Lead', a.id), c = await add('Writer', b.id);
    const path = '/employees/' + a.id;
    for (const managerId of [a.id, b.id, c.id, crypto.randomUUID()]) {
      assert.equal((await app.request(path + '/manage', { type: 'report', managerId })).status, 422);
    }
    await app.call('/employees/' + b.id + '/manage', { type: 'report', managerId: null });
    await app.call(path + '/manage', { type: 'report', managerId: c.id });
    const empty = await app.call<{ preview: string }>(path + '/impact');
    const wrong = { type: 'pause', paused: true, preview: empty.preview };
    assert.equal((await app.request('/employees/' + b.id + '/manage', wrong)).status, 409);
    assert.equal((await app.request(path + '/manage', { ...wrong, preview: '' })).status, 422);
    await app.call(path + '/manage', wrong);
    await app.call(path + '/manage', { type: 'pause', paused: true });
    await app.close();
    app = await serve(root, join(root, 'runner'));
    assert.equal((await app.call<unknown[]>(path + '/history')).length, 2);
    const person = (await app.call<{ id: string; managerId: string; paused: boolean }[]>('/employees')).find(row => row.id === a.id);
    assert.equal(person?.managerId, c.id);
    assert.equal(person?.paused, true);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a busy local room yields the next available slot to another ready room', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-rotation-'));
  const app = await serve(root, join(root, 'runner'), 2);
  try {
    const paths = [];
    for (const name of ['Research', 'Reports']) {
      const { id } = await app.call<{ id: string }>('/projects', {
        name, repository: 'local', branch: 'main', objective: 'Test runner fairness', constraints: '',
        runnerIds: [localRunnerId], lead: { runnerId: localRunnerId, adapter: 'reference' }, publisherId: localRunnerId,
      });
      paths.push(id);
    }
    const inspect = await app.claim();
    assert.equal(inspect?.job.project.id, paths[0]);
    assert.ok(inspect);
    await app.call('/runner/jobs/' + inspect.job.id + '/complete',
      { lease: inspect.lease, ok: true, result: { sha: 'a'.repeat(40) } }, app.token);
    assert.equal((await app.claim())?.job.project.id, paths[1]);
    assert.equal((await app.claim())?.job.project.id, paths[0]);
    assert.equal(await app.claim(), null);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('retirement checks live obligations and retains identity, restrictions and history through restoration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-retirement-'));
  let app = await serve(root, join(root, 'runner'));
  try {
    const add = (name: string, managerId?: string) =>
      app.call<{ id: string }>('/employees', { name, title: 'Agent', managerId });
    const leader = await add('Mira'), sam = await add('Sam', leader.id);
    const path = '/employees/' + sam.id;
    const review = () => app.call<RetirementPreview>(path + '/retirement');
    const request = (preview: string, retired = true) => ({ preview, retired, confirm: true });
    const permissions = await app.call<EmployeePolicy>(path + '/permissions');
    permissions.rules.review = false;
    const saved = await app.call<EmployeePolicy>(path + '/permissions', permissions);
    const clean = await review();
    assert.deepEqual(clean.responsibilities, []);
    const report = await add('Eli', sam.id);
    const roster = { name: 'Research', director: sam.id, members: [sam.id] };
    const group = await app.call<{ id: string; version: number }>('/departments', { type: 'create', roster });
    const draft = { name: 'Tests', members: [leader.id], reviewerId: sam.id };
    const team = await app.call<{ id: string }>('/team-templates', draft);
    const blocked = await review();
    assert.deepEqual(blocked.responsibilities.map(x => x.kind), ['department', 'report', 'team']);
    for (const entry of [clean, blocked]) {
      assert.equal((await app.request(path + '/retirement', request(entry.preview))).status, 409);
    }
    await app.call('/departments', { type: 'archive', ...group });
    await app.call('/employees/' + report.id + '/manage', { type: 'report', managerId: leader.id });
    await app.call('/team-templates/' + team.id + '/remove', {});
    const pending = request((await review()).preview);
    assert.equal((await app.request(path + '/retirement', { ...pending, confirm: false })).status, 422);
    const outcomes = await Promise.all([1, 2].map(() => app.request(path + '/retirement', pending)));
    assert.deepEqual(outcomes.map(response => response.status).sort(), [200, 409]);
    await app.close();
    app = await serve(root, join(root, 'runner'));
    const find = async () => (await app.call<Employee[]>('/employees'))
      .find(item => item.id === sam.id)!;
    assert.deepEqual(await find(), { id: sam.id, name: 'Sam', title: 'Agent', managerId: null, paused: true, retired: true });
    const resume = { type: 'pause', paused: false };
    assert.equal((await app.request(path + '/manage', resume)).status, 409);
    assert.equal((await app.request(path + '/permissions', saved)).status, 404);
    assert.equal((await app.request('/employees', { name: 'New', title: 'Writer', managerId: sam.id })).status, 422);
    assert.equal((await app.request('/departments', { type: 'create', roster })).status, 422);
    assert.equal((await app.request('/team-templates', draft)).status, 422);
    await app.call(path + '/retirement', request((await review()).preview, false));
    assert.equal((await find()).paused, true);
    assert.deepEqual(await app.call(path + '/permissions'), saved);
    await app.call(path + '/manage', resume);
    assert.equal((await find()).paused, false);
    assert.equal((await app.request(path + '/retirement', pending)).status, 409);
    const history = await app.call<{ action: string }[]>(path + '/history');
    assert.equal(history.filter(row => row.action.startsWith('Retired')).length, 1);
    assert.ok(history.some(row => row.action.includes('Previously reported to Mira')));
    assert.ok(history.some(row => row.action.includes('Restored')));
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
