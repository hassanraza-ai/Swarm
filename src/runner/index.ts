import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { configSchema, registration, type Config } from './config.js';
import { perform } from './git.js';
import { id, runnerJob } from '../shared/protocol.js';

const credentialsSchema = z.object({ id, token: z.string().regex(/^[\w-]{43}$/), server: z.url() });
const claimSchema = z.object({ job: runnerJob, lease: z.string(), leaseSeconds: z.number().positive() }).nullable();
type Claim = NonNullable<z.infer<typeof claimSchema>>;

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function post(config: Config, path: string, body: object, token?: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(config.server.replace(/\/$/, '') + '/api/v1/runner/' + path, {
    method: 'POST', redirect: 'error', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(response.status, data.error ?? 'Runner request failed');
  return data;
}

async function runClaim(config: Config, auth: string, claim: Claim, shutdown: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown]);
  const endpoint = 'jobs/' + claim.job.id + '/';
  const lease = claim.lease;
  let timer: NodeJS.Timeout | undefined;
  let renewing: Promise<void> | null = null;
  const startWatchdog = (from: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('Job lease expired')),
      Math.max(0, from + (claim.leaseSeconds - 5) * 1000 - Date.now()));
  };
  const renew = async () => {
    signal.throwIfAborted();
    if (!renewing) {
      const started = Date.now();
      renewing = post(config, endpoint + 'heartbeat', { lease }, auth, signal).then(() => {
        startWatchdog(started);
      }).catch(error => {
        if (error instanceof ApiError && [401, 409].includes(error.status)) controller.abort(error);
        throw error;
      }).finally(() => { renewing = null; });
    }
    await renewing;
  };
  startWatchdog(Date.now() - 8000);
  const heartbeat = setInterval(() => void renew().catch(() => {}), 12_000);
  let events = Promise.resolve();
  const progress = (text: string) => {
    events = events.then(async () => {
      if (!signal.aborted) await post(config, endpoint + 'event', { lease, text: text.slice(0, 220) }, auth, signal);
    }).catch(() => {});
  };
  const finish = async (result: { ok: true; result: unknown } | { ok: false; error: string }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await post(config, endpoint + 'complete', { lease, ...result }, auth, signal);
        return;
      } catch (error) {
        if (error instanceof ApiError || attempt === 2) throw error;
        await delay(1000, undefined, { signal });
      }
    }
  };

  try {
    await renew();
    const result = await perform(claim.job, config, { signal, confirmLease: renew, progress });
    await events;
    await finish({ ok: true, result });
    console.log('Completed ' + claim.job.label);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 4000) : 'Job failed';
    const stale = error instanceof ApiError && [401, 409].includes(error.status);
    if (!signal.aborted && !stale) {
      try { await finish({ ok: false, error: reason }); }
      catch (failure) { console.error('Could not report failure', String(failure)); }
    }
    console.error(claim.job.label + ' · ' + reason);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timer);
    controller.abort();
  }
}

async function main() {
  const [command, file, value, option] = process.argv.slice(2);
  if (!command || ['help', '--help'].includes(command)) {
    console.log('Swarm runner\n  init CONFIG SERVER [--reference]\n  enroll CONFIG (from SWARM_ENROLLMENT_CODE or stdin)\n  start CONFIG');
    return;
  }
  if (!file) throw new Error('Provide the runner config path');
  const path = resolve(file);
  const credentials = path + '.credentials.json';
  if (command === 'init') {
    const config = configSchema.parse({
      server: value, name: hostname().slice(0, 100), publisher: false,
      adapters: [option === '--reference' ? { name: 'reference', builtin: 'reference' } : { name: 'codex', builtin: 'codex' }],
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Wrote ' + path);
    return;
  }
  const config = configSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  config.workRoot = resolve(dirname(path), config.workRoot);
  if (command === 'enroll') {
    let code = process.env.SWARM_ENROLLMENT_CODE ?? '';
    if (!code) {
      process.stderr.write('Paste the one-time enrollment code and press Enter.\n');
      for await (const line of process.stdin.setEncoding('utf8')) {
        code += line;
        if (code.includes('\n')) break;
      }
    }
    const enrolled = z.object({ id, token: credentialsSchema.shape.token }).parse(await post(
      config, 'enroll', { code: code.trim(), registration: registration(config) }));
    await writeFile(credentials, JSON.stringify({ ...enrolled, server: config.server }) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Enrolled ' + config.name);
    return;
  }
  if (command !== 'start') throw new Error('Unknown runner command: ' + command);
  const auth = credentialsSchema.parse(JSON.parse(await readFile(credentials, 'utf8')));
  if (auth.server !== config.server) throw new Error('Runner credentials belong to a different server');
  const shutdown = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => shutdown.abort());
  const running = new Set<Promise<void>>();
  console.log(config.name + ' polling ' + config.server + ' with ' + config.slots + ' slot(s)');
  try {
    while (!shutdown.signal.aborted) {
      if (running.size < config.slots) {
        try {
          const claim = claimSchema.parse(await post(config, 'claim', {}, auth.token, shutdown.signal));
          if (claim) {
            const promise = runClaim(config, auth.token, claim, shutdown.signal)
              .finally(() => running.delete(promise));
            running.add(promise);
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            shutdown.abort();
            throw error;
          }
          if (!shutdown.signal.aborted) console.error('Claim failed', String(error));
        }
      }
      await delay(2000, undefined, { signal: shutdown.signal }).catch(() => {});
    }
  } finally {
    await Promise.allSettled(running);
  }
}
await main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
