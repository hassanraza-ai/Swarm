const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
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

    const binary = resolve(process.argv[2] ?? 'artifacts/linux-unpacked/swarm');
    const history = join(project.packagePath, 'history.jsonl');
    let baseline = await readFile(history, 'utf8');
    if (!baseline.trim()) throw new Error('Expected a recorded project history');
    for (const pass of ['initial', 'reopen']) {
      const linux = process.platform === 'linux';
      const args = ['--user-data-dir=' + join(home, 'profile'), project.packagePath];
      const receipt = join(home, 'smoke-receipt');
      // Unpacked test builds lack the sandbox helper permissions set by the
      // Debian installer. Installed CI packages use their normal sandbox.
      if (linux && !process.argv.includes('--installed')) args.unshift('--no-sandbox');
      const child = spawn(linux ? 'xvfb-run' : binary, linux ? ['-a', binary, ...args] : args, {
        stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...process.env, SWARM_HOME: home, SWARM_DESKTOP_SMOKE: '1',
          SWARM_LOCAL_ADAPTER: 'reference', SWARM_DESKTOP_PORT: String(port) },
      });
      const deadline = setTimeout(() => child.kill(), 60000);
      try {
        const [code] = await once(child, 'close');
        if (code !== 0 || await readFile(receipt, 'utf8') !== '/projects/' + id) {
          throw new Error('Packaged desktop app failed its ' + pass + ' launch');
        }
        await rm(receipt);
      } finally { clearTimeout(deadline); }
      await fetch('http://127.0.0.1:' + port + '/api/v1/health', { signal: AbortSignal.timeout(1500) }).then(
        () => { throw new Error('Desktop app left its server running after quit'); }, error => {
          if (error.cause?.code !== 'ECONNREFUSED') throw error;
        });
      const latest = await readFile(history, 'utf8');
      if (!latest.startsWith(baseline)) throw new Error('Original project history missing');
      baseline = latest;
      console.log('Desktop ' + pass + ' launch, history and backend shutdown passed');
    }
  } finally { await rm(home, { recursive: true, force: true }); }
}
smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
