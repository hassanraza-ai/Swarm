import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { configSchema } from '../src/runner/config.js';
import { perform } from '../src/runner/git.js';
import { checked } from '../src/runner/process.js';
import { runnerJob } from '../src/shared/protocol.js';

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'swarm-cache-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const config = configSchema.parse({
    server: 'http://127.0.0.1:8787', name: 'Cache test', workRoot: join(root, 'runner'),
    adapters: [{ name: 'demo', builtin: 'reference' }],
  });
  const cache = join(config.workRoot, 'repositories');
  const git = (cwd: string, ...args: string[]) => checked('git', args, 'Git fixture', { cwd });
  const source = async (path: string, ref: string) => {
    await git(root, 'init', '--bare', path);
    // Inspection only reads advertised heads. No commit, checkout or external service.
    await writeFile(join(path, 'refs', 'heads', 'main'), ref + '\n');
  };
  const inspect = (localRepository: string, repository = 'local') => perform(runnerJob.parse({
    version: 1, id: randomUUID(), attempt: 1, mode: 'inspect', label: 'Read head', adapter: null,
    project: { id: randomUUID(), generation: 1, repository, localRepository, branch: 'main', base: null,
      name: 'Desk', objective: 'Read current head', constraints: '' }, input: {},
  }), config, { signal: AbortSignal.timeout(15000), confirmLease: async () => {}, progress: () => {} });
  return { root, git, cache, source, inspect };
}

test('case-distinct package directories never reuse the other repository or its cache', async t => {
  const { root, source, inspect, cache } = await fixture(t);
  const upper = join(root, 'Desk'), lower = join(root, 'desk');
  await source(upper, 'a'.repeat(40));
  assert.deepEqual(await inspect(upper), { sha: 'a'.repeat(40) });
  // On a case-insensitive volume, model moving the old package before opening the new one.
  if (existsSync(lower)) await rename(upper, join(root, 'previous'));
  await source(lower, 'b'.repeat(40));
  assert.deepEqual(await inspect(lower), { sha: 'b'.repeat(40) });
  assert.equal((await readdir(cache)).length, 2);
});

test('a stale cache or a separate push target blocks the job without disclosing paths', async t => {
  const { root, source, inspect, cache, git } = await fixture(t);
  const path = join(root, 'current'), foreign = join(root, 'private-path');
  await source(path, 'a'.repeat(40));
  await source(foreign, 'b'.repeat(40));
  await Promise.all([inspect(path), inspect(path)]);
  const entries = await readdir(cache);
  assert.equal(entries.length, 1);
  const mirror = join(cache, entries[0]);
  for (const key of ['remote.origin.pushurl', 'remote.origin.url']) {
    await git(mirror, 'config', key, foreign);
    await assert.rejects(inspect(path), { message: 'Cached Git remote does not match the assigned repository' });
    await git(mirror, 'config', '--unset', key);
  }
});

test('local paths must be absolute and cannot override GitHub jobs', async t => {
  const { root, inspect, cache } = await fixture(t);
  await assert.rejects(inspect('relative'), /absolute local repository/);
  await assert.rejects(inspect(join(root, 'other'), 'https://github.com/fixture/project'), /local repository/);
  assert.ok(!existsSync(cache));
});
