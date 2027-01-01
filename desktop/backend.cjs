const { fork } = require('node:child_process');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function projectArgument(args, cwd) {
  const path = args.find(arg => !arg.startsWith('-') && /\.swarm\/?$/.test(arg.replaceAll('\\', '/')));
  return path ? resolve(cwd, path) : null;
}

async function probe(origin) {
  let response;
  try {
    response = await fetch(origin + '/api/v1/health', { signal: AbortSignal.timeout(1500), redirect: 'error' });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return 'vacant';
    throw error;
  }
  if (!response.ok || (await response.json().catch(() => null))?.ok !== true) return 'foreign';
  const workspace = await fetch(origin + '/api/v1/workspace', {
    signal: AbortSignal.timeout(1500), redirect: 'error',
  });
  const data = await workspace.json().catch(() => null);
  if (workspace.ok && data?.local === true && typeof data?.localRunnerId === 'string') return 'swarm';
  if (workspace.status === 401 && ['Sign in to Swarm', 'Session expired. Sign in to Swarm.'].includes(data?.error)) return 'swarm';
  return 'foreign';
}

async function startBackend(root, port, executable = process.execPath, extraEnvironment = {}) {
  const origin = 'http://127.0.0.1:' + port;
  const state = await probe(origin);
  if (state === 'swarm') return { origin, stop: async () => {} };
  if (state === 'foreign') throw new Error('Another application is using ' + origin + '. Close it or set SWARM_DESKTOP_PORT.');

  const child = fork(resolve(root, 'dist/server/index.js'), [], {
    cwd: root, execPath: executable, execArgv: [], silent: true,
    env: { ...process.env, ...extraEnvironment, SWARM_STORAGE: 'local', SWARM_ORIGIN: origin,
      HOST: '127.0.0.1', PORT: String(port) },
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1800); });
  child.stdout.resume();
  let failure;
  child.on('error', error => { failure = error; });
  let exited = false;
  const done = new Promise(resolve => child.on('close', () => { exited = true; resolve(); }));
  async function stop() {
    if (exited) return;
    if (child.connected) child.send('shutdown', () => {});
    else child.kill();
    const deadline = setTimeout(() => child.kill(), 7000);
    try { await done; } finally { clearTimeout(deadline); }
  }
  try {
    for (let poll = 0; poll < 80; poll++) {
      if (failure || exited) throw failure ?? new Error('Swarm exited during startup. ' + diagnostics.trim());
      const state = await probe(origin);
      if (state === 'swarm') return { origin, stop, exited: done };
      if (state === 'foreign') throw new Error('Another application started on ' + origin);
      await delay(250);
    }
    throw new Error('Swarm did not start within 20 seconds. ' + diagnostics.trim());
  } catch (error) {
    await stop();
    throw error;
  }
}

async function openProject(origin, path) {
  const response = await fetch(origin + '/api/v1/projects/open', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }), signal: AbortSignal.timeout(30000), redirect: 'error',
  });
  if (response.status === 401) return '/projects/open?path=' + encodeURIComponent(path);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Could not open the project');
  if (typeof result.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(result.id)) throw new Error('Swarm returned an invalid project ID');
  return '/projects/' + result.id;
}

// Check only the child this application started. A separately managed server
// keeps running on exit, so the desktop should neither query nor stop its jobs.
async function quitImpact(backend) {
  if (!backend?.exited) return null;
  try {
    const response = await fetch(backend.origin + '/api/v1/workspace', {
      signal: AbortSignal.timeout(1800), redirect: 'error', cache: 'no-store',
    });
    if (response.ok) {
      const { control } = await response.json();
      const counts = [control?.active, control?.queued, control?.publishing];
      if (counts.every(value => Number.isSafeInteger(value) && value >= 0)) {
        if (!counts.some(Boolean)) return null;
        const describe = (count, label) => count + ' ' + label + (count === 1 ? '' : 's');
        return [describe(counts[0], 'active lease'), describe(counts[1], 'queued job'),
          describe(counts[2], 'GitHub write') + ' in progress'].join(' · ');
      }
    }
  } catch { /* A locked or unreachable coordinator must not look idle. */ }
  return 'Could not check the local queue. Work may still be running.';
}

// Electron can send a window close and a quit request while the same dialog
// is open. Only the final quit, after shutdown settles, is allowed through.
function quitGuard({ ready, confirm, stop, exit, fail }) {
  let state = 'open';
  return function request(event) {
    if (state === 'stopped') return;
    event.preventDefault();
    if (state !== 'open') return;
    state = 'checking';
    return (async () => {
      try {
        const backend = await ready();
        const impact = await quitImpact(backend);
        if (impact && !await confirm(impact)) {
          state = 'open';
          return;
        }
        state = 'stopping';
        await stop(backend);
        state = 'stopped';
        exit();
      } catch (error) {
        state = 'open';
        fail(error);
      }
    })();
  };
}

module.exports = { openProject, projectArgument, startBackend, quitGuard, quitImpact };
