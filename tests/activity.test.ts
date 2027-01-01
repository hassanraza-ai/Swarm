import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvent } from '../src/server/history.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes } from '../src/shared/protocol.js';

test('desktop activity changes after a package opens and workflow commits, never on reads or rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-activity-'));
  const store = await LocalStore.open(root);
  try {
    const token = await store.setLocalRunner({ name: 'Local', slots: 1, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] });
    const before = store.activity.current;
    const project = await store.createProject({
      name: 'Inbox', repository: 'local', branch: 'main', objective: 'Verify updates', constraints: '',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    });
    const opened = store.activity.current;
    assert.notEqual(opened, before);
    await store.summaries();
    await assert.rejects(store.transaction({ project }, async db => {
      await appendEvent(db, project, 1, 'discard');
      assert.equal(store.activity.current, opened);
      throw Error('rollback');
    }), /rollback/);
    assert.equal(store.activity.current, opened);
    assert.ok(await store.claim(token));
    assert.notEqual(store.activity.current, opened);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});
