import { createServer as createHttpServer } from 'node:http';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

interface Backend {
  origin: string;
  exited?: Promise<void>;
  stop(): Promise<void>;
}
const { openProject, projectArgument, startBackend, quitImpact, quitGuard } = createRequire(import.meta.url)('../desktop/backend.cjs') as {
  quitImpact(instance: Backend): Promise<string | null>;
  quitGuard(options: {
    ready(): Promise<Backend>; confirm(impact: string): Promise<boolean>;
    stop(instance: Backend): Promise<void>; exit(): void; fail(error: unknown): void;
  }): (event: { preventDefault(): void }) => Promise<void> | void;
  openProject(origin: string, path: string): Promise<string>;
  projectArgument(args: string[], cwd: string): string | null;
  startBackend(root: string, port: number, executable?: string, env?: NodeJS.ProcessEnv): Promise<Backend>;
};

test('recognizes the Swarm package argument while ignoring launcher flags', () => {
  const cwd = resolve('fixture home');
  assert.equal(projectArgument(['--no-sandbox', 'spaces in the path.swarm'], cwd), join(cwd, 'spaces in the path.swarm'));
  assert.equal(projectArgument(['--settings.swarm', 'launcher.cjs'], cwd), null);
});

test('desktop backend starts, reuses, opens a package, and shuts down only the server it owns', { timeout: 25_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-desktop-backend-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const source = fileURLToPath(new URL('../', import.meta.url));
  const root = await mkdtemp(join(source, '.swarm-desktop-install-'));
  let own: Backend | undefined;
  try {
    await cp(join(source, 'dist'), join(root, 'dist'), { recursive: true });
    own = await startBackend(root, port, process.execPath, {
      SWARM_HOME: directory, SWARM_OWNER_PASSWORD: '', SWARM_LOCAL_ADAPTER: 'reference',
    });
    const attached = await startBackend(root, port, process.execPath);
    assert.equal(await quitImpact(attached), null);
    assert.equal(await quitImpact(own), null);
    await attached.stop();
    const dashboard = await fetch(own.origin);
    assert.equal(dashboard.status, 200);
    assert.match(await dashboard.text(), /<title>Swarm\b/);

    const send = async (path: string, body?: object) => {
      const response = await fetch(own!.origin + '/api/v1' + path, body ? {
        method: 'POST', body: JSON.stringify(body),
        headers: { Origin: own!.origin, 'Content-Type': 'application/json' },
      } : undefined);
      assert.ok(response.ok);
      return response.json();
    };
    const settings = await send('/workspace');
    const runner = settings.localRunnerId;
    const { id } = await send('/projects', {
      name: 'Desktop unit project', objective: 'Verify folder open and closing the launcher.',
      repository: 'local', branch: 'main', constraints: '', runnerIds: [runner],
      lead: { runnerId: runner, adapter: 'reference' }, publisherId: runner,
    });
    const { project } = await send('/projects/' + id);
    assert.equal(await openProject(own.origin, project.packagePath), '/projects/' + id);
    await own.stop();
    await assert.rejects(fetch(own.origin + '/api/v1/health'));
  } finally {
    await own?.stop();
    await rm(root, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test('closing during active work offers one decision, respects cancel and waits for shutdown', async () => {
  let status = 200;
  let control = { active: 1, queued: 2, publishing: 0 };
  const server = createHttpServer((req, res) => {
    assert.equal(req.url, '/api/v1/workspace');
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ control, private: 'excluded' }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const steps: string[] = [];
    const backend = { origin, exited: new Promise<void>(() => {}), async stop() { steps.push('stop'); } };
    let approve = false;
    const guard = quitGuard({
      ready: async () => backend,
      confirm: async summary => {
        assert.match(summary, /1 active lease · 2 queued jobs/);
        assert.doesNotMatch(summary, /excluded/);
        steps.push('confirm');
        return approve;
      },
      stop: async instance => { await instance.stop(); steps.push('stopped'); },
      exit: () => { steps.push('exit'); },
      fail: (error: unknown) => { throw error; },
    });
    let held = 0;
    const event = { preventDefault() { held++; } };
    await Promise.all([guard(event), guard(event)]);
    assert.deepEqual(steps, ['confirm']);
    assert.equal(held, 2);
    approve = true;
    await Promise.all([guard(event), guard(event)]);
    assert.deepEqual(steps, ['confirm', 'confirm', 'stop', 'stopped', 'exit']);
    await guard(event);
    assert.equal(held, 4);
    control = { active: 0, queued: 0, publishing: 0 };
    assert.equal(await quitImpact(backend), null);
    control.queued = -1;
    assert.match(await quitImpact(backend) ?? '', /Could not check/);
    status = 401;
    assert.match(await quitImpact(backend) ?? '', /Could not check/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the company launcher accepts only HTTPS origins and never forwards pasted sign-in data', () => {
  const { companyOrigin } = createRequire(import.meta.url)('../desktop/company.cjs');
  assert.equal(companyOrigin(' HTTPS://HQ.Example.com:443/ '), 'https://hq.example.com');
  assert.equal(companyOrigin('https://team.example:8443'), 'https://team.example:8443');
  assert.equal(companyOrigin('https://[::1]:9443'), 'https://[::1]:9443');
  for (const value of [null, 1, {}, '', 'https://', 'http://hq.test', 'https://user:pass@hq.test', 'file:///secret',
    'https://hq.test/?code=secret', 'https://hq.test/#private', 'https://hq.test/a/..', 'https://hq.test//',
    'https://hq.test%40other.test', 'https://hq.test\\other.test', 'https://hq.test:99999', 'https://127.1',
    'https://hq.test\nother', 'https://hq..test', 'https://-hq.test', 'https://hq.test:0', 'x'.repeat(500)]) {
    assert.equal(companyOrigin(value), null);
  }
});
