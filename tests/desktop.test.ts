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
  stop(): Promise<void>;
}
const { openProject, projectArgument, startBackend } = createRequire(import.meta.url)('../desktop/backend.cjs') as {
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
