import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server/app.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes, type ProjectSetup, type RunnerJob } from '../src/shared/protocol.js';
import type { ProjectView } from '../src/shared/views.js';
import { checked } from '../src/runner/process.js';

const adapter = { name: 'reference', builtin: 'reference' as const };
const registration = { name: 'This computer', slots: 1, publisher: true, adapters: [{ name: adapter.name, modes: [...agentModes] }] };
type Claim = { job: RunnerJob; lease: string };

async function serve(root: string, runnerRoot: string) {
  const store = await LocalStore.open(root);
  const token = await store.setLocalRunner(registration);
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
    config: { server: origin, workRoot: runnerRoot, publisher: true, slots: 1, name: registration.name, adapters: [adapter] },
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

    async function run(mode: RunnerJob['mode']) {
      const item = await app.claim();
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
    const copied = join(root, 'portable.swarm');
    await cp(packagePath, copied, { recursive: true });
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
    await app.call(path + '/approve', { revisionId: first.revisions[0].id });
    const interrupted = await app.claim();
    assert.ok(interrupted);
    assert.equal(interrupted.job.mode, 'implement');
    await app.close();
    app = await serve(join(root, 'fresh-install'), join(root, 'runner-three'));
    const firstTwo = [await run('implement'), await run('implement')];
    assert.equal(firstTwo.find(job => job.id === interrupted.job.id)?.attempt, interrupted.job.attempt + 1);
    const dependent = await run('implement');
    assert.deepEqual(dependent.input.commits.map(commit => commit.task), ['first', 'second']);
    await run('deliver');
    const delivered = await view();
    assert.equal(delivered.project.phase, 'delivered');
    assert.equal(delivered.project.delivery?.url, null);
    assert.ok(delivered.project.delivery?.branch);
    assert.ok(delivered.discussion.some(post => post.kind === 'agent' && post.role === 'Writer 1' && post.text.includes('handoff.txt')));
    await app.call(path + '/apply', {});
    await app.call(path + '/apply', {});
    assert.equal((await view()).project.delivery?.applied, true);
    assert.match(await readFile(join(copied, 'repository', 'swarm-demo', 'handoff.txt'), 'utf8'), /first, second/);
    const file = JSON.parse(await readFile(join(copied, 'project.json'), 'utf8'));
    assert.equal(file.project.delivery.applied, true);
    assert.ok(file.jobs.find((job: { taskId: string }) => job.taskId === 'handoff')?.input?.commits?.length === 2);
    assert.match(await readFile(join(copied, 'START_HERE.md'), 'utf8'), /Verified delivery/);
    const ref = await checked('git', ['rev-parse', 'HEAD'], 'Inspect applied commit', { cwd: join(copied, 'repository') });
    assert.equal(ref, delivered.project.delivery?.sha);
    await app.call(path + '/revise', { feedback: 'Plan the follow-up work.', setup: { ...setup, objective: 'Plan a second run.' } });
    assert.equal((await view()).project.generation, 2);
    assert.match(await readFile(join(copied, 'history.jsonl'), 'utf8'), /Deliver the portable notes fixture/);
    assert.match(await readFile(join(copied, 'START_HERE.md'), 'utf8'), /Plan a second run/);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('a GitHub-backed package retains a remote runner’s planning commit in its own checkout', {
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
  } finally {
    if (app) await app.close();
    if (previousConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previousConfig;
    await rm(root, { recursive: true, force: true });
  }
});
