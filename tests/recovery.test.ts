import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { localRunnerId, LocalStore } from '../src/server/local-store.js';
import { agentModes } from '../src/shared/protocol.js';
import { copyPackage, verifyBackup } from '../src/server/recovery.js';
import { checked } from '../src/runner/process.js';

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'swarm-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const store = await LocalStore.open(root);
  try {
    await store.setLocalRunner({ name: 'PC', slots: 1, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] });
    const id = await store.createProject({ name: 'Recovery', repository: 'local', branch: 'main',
      objective: 'Check restoration.', constraints: '', runnerIds: [localRunnerId],
      lead: { runnerId: localRunnerId, adapter: 'reference' }, publisherId: localRunnerId });
    return { root, source: (await store.detail(id)).project.packagePath!, backup: join(root, 'saved') };
  } finally { await store.stop(); }
}

test('offline CLI preserves the source, refuses overwrite and fails closed on damage', async t => {
  const { root, source, backup } = await fixture(t);
  const cli = (...args: string[]) => checked(process.execPath, ['scripts/recovery.mjs', ...args], 'Recovery');
  const original = await readFile(join(source, 'project.sqlite'));
  const saved = JSON.parse(await cli('backup', source, backup));
  assert.equal(JSON.parse(await cli('verify', backup)).digest, saved.digest);
  await assert.rejects(access(join(backup, 'package', 'catalog.sqlite')), { code: 'ENOENT' });
  await assert.rejects(copyPackage('backup', source, backup), { code: 'EEXIST' });
  await assert.rejects(copyPackage('backup', source, join(source, 'nested')), /outside/);
  const recovered = JSON.parse(await cli('restore', backup, join(root, 'new copy')));
  assert.equal(recovered.digest, saved.digest);
  await assert.rejects(copyPackage('restore', backup, join(root, 'new copy')), { code: 'EEXIST' });
  await writeFile(join(backup, 'package', 'history.jsonl'), 'changed');
  await assert.rejects(verifyBackup(backup), /differ/);
  await assert.rejects(copyPackage('restore', backup, join(root, 'invalid')), /differ/);
  await assert.rejects(access(join(root, 'invalid')), { code: 'ENOENT' });
  for (const folder of [source, recovered.path]) assert.deepEqual(await readFile(join(folder, 'project.sqlite')), original);
});

test('rejects unfinished writes, linked data, identity mismatches and missing recorded commits', async t => {
  const { root, source, backup } = await fixture(t);
  const copy = () => copyPackage('backup', source, backup);
  const sidecar = join(source, 'project.sqlite-wal');
  await writeFile(sidecar, '');
  await assert.rejects(copy(), /Close Swarm/);
  await rm(sidecar);
  if (process.platform !== 'win32') {
    const link = join(source, 'unexpected');
    await symlink(join(root, 'catalog.sqlite'), link);
    await assert.rejects(copy(), /Linked files/);
    await rm(link);
  }
  const file = join(source, 'swarm.json');
  const original = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...original, id: localRunnerId }));
  await assert.rejects(copy(), /identity/);
  await writeFile(file, JSON.stringify(original));
  const db = new DatabaseSync(join(source, 'project.sqlite'));
  try { db.prepare('UPDATE projects SET base=?').run('a'.repeat(40)); }
  finally { db.close(); }
  await assert.rejects(copy(), /recorded commit/);
  await assert.rejects(access(backup), { code: 'ENOENT' });
});
