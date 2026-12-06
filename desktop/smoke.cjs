const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

async function smoke() {
  const { LocalStore, localRunnerId } = await import('../dist/server/local-store.js');
  const { agentModes } = await import('../dist/shared/protocol.js');
  const home = await mkdtemp(join(tmpdir(), 'swarm-desktop-ci-'));
  try {
    const store = await LocalStore.open(home);
    await store.setLocalRunner({
      name: 'This computer', slots: 1, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }],
    });
    const id = await store.createProject({
      name: 'Desktop smoke project', objective: 'Verify that the desktop app opens a project folder.',
      repository: 'local', branch: 'main', constraints: '',
      runnerIds: [localRunnerId], lead: { runnerId: localRunnerId, adapter: 'reference' }, publisherId: localRunnerId,
    });
    const { project } = await store.detail(id);
    await store.stop();
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));

    const binary = resolve('artifacts/linux-unpacked/swarm');
    const child = spawn('xvfb-run', ['-a', binary, '--no-sandbox', project.packagePath], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, SWARM_HOME: home, SWARM_DESKTOP_SMOKE: '1',
        SWARM_LOCAL_ADAPTER: 'reference', SWARM_DESKTOP_PORT: String(port) },
    });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; process.stdout.write(chunk); });
    const deadline = setTimeout(() => child.kill(), 45000);
    try {
      const [code] = await once(child, 'close');
      if (code !== 0 || !stdout.includes('Desktop smoke passed')) throw new Error('Packaged desktop app failed its smoke check');
    } finally { clearTimeout(deadline); }
    await fetch('http://127.0.0.1:' + port + '/api/v1/health', { signal: AbortSignal.timeout(1000) }).then(
      () => { throw new Error('Desktop app left its server running after quit'); }, () => {});
  } finally { await rm(home, { recursive: true, force: true }); }
}
smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
