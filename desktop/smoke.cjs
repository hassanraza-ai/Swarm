const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve, dirname } = require('node:path');
const { pathToFileURL } = require('node:url');

async function seed(home, source) {
  const { LocalStore, localRunnerId } = await import(pathToFileURL(join(source, 'dist/server/local-store.js')));
  const { agentModes } = await import(pathToFileURL(join(source, 'dist/shared/protocol.js')));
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
  return { id, folder: project.packagePath };
}

async function smoke() {
  const mode = process.argv.find(arg => ['--seed', '--upgrade', '--removed'].includes(arg));
  if (mode && !process.env.SWARM_UPGRADE_HOME) throw Error('Provide a new test directory in SWARM_UPGRADE_HOME');
  const home = mode ? resolve(process.env.SWARM_UPGRADE_HOME) : await mkdtemp(join(tmpdir(), 'swarm-desktop-ci-'));
  const checkpoint = join(home, 'upgrade-test.json');
  const source = mode === '--seed' ? resolve(process.env.SWARM_BASELINE || 'baseline') : resolve(__dirname, '..');
  const binary = resolve(process.argv[2] ?? 'artifacts/linux-unpacked/swarm');
  if (mode === '--seed') await mkdir(home, { mode: 0o700 });
  try {
    const prior = mode && mode !== '--seed' ? JSON.parse(await readFile(checkpoint, 'utf8')) : null;
    const { id, folder } = prior ?? await seed(home, source);
    const history = join(folder, 'history.jsonl');
    let baseline = await readFile(history, 'utf8');
    if (!baseline.trim() || (prior && baseline !== prior.history)) throw Error('Workspace history changed between installations');
    if (mode === '--removed') {
      if (prior.stage !== '--upgrade') throw Error('Missing completed upgrade');
      await readFile(join(home, 'catalog.sqlite'));
      console.log('Workspace catalog and recorded history survived removal');
      return;
    }
    if (mode) {
      const resources = process.platform === 'darwin' ? '../Resources' : 'resources';
      const packaged = join(dirname(binary), resources, 'app', 'package.json');
      const version = JSON.parse(await readFile(packaged, 'utf8')).version;
      const expected = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).version;
      if (version !== expected || (prior && (prior.stage !== '--seed' || prior.version === version))) {
        throw Error('Unexpected installed version or upgrade order');
      }
      console.log('Testing installed desktop ' + version);
    }
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));

    const passes = mode === '--seed' ? ['baseline'] : [mode ? 'upgrade' : 'initial', 'reopen'];
    for (const pass of passes) {
      const linux = process.platform === 'linux';
      const args = ['--user-data-dir=' + join(home, 'profile'), folder];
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
    if (mode) await writeFile(checkpoint, JSON.stringify({ id, folder, history: baseline, stage: mode,
      version: JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).version }), { mode: 0o600 });
  } finally {
    // Only clean up a directory created here. CI owns its cross-install workspace.
    if (!mode) await rm(home, { recursive: true, force: true });
  }
}
smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
