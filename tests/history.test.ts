import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appendEvent, history, historyQuery } from '../src/server/history.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { cancel, requestRevision } from '../src/server/workflow.js';
import { agentModes } from '../src/shared/protocol.js';

test('history cursors are positive decimal bigint strings and cannot select another project', () => {
  for (const before of ['9223372036854775808', '01', '-1', '1.0', '1e2', '0', 'x', ['1'], 1]) {
    assert.equal(historyQuery.safeParse({ before }).success, false);
  }
  assert.equal(historyQuery.safeParse({ project: 'other' }).success, false);
  assert.equal(historyQuery.parse({ before: '9007199254740993' }).before, '9007199254740993');
});

test('replay reads atomic package checkpoints across generations, pagination, rollback and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-history-'));
  let store = await LocalStore.open(root);
  try {
    await store.setLocalRunner({ name: 'Local', timed: true, slots: 1, publisher: true,
      adapters: [{ name: 'demo', modes: [...agentModes] }] });
    const project = await store.createProject({ name: 'Archive', branch: 'main', repository: 'local',
      lead: { runnerId: localRunnerId, adapter: 'demo' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      objective: 'Confirm operational history', constraints: '', limits: { attempts: 4, minutes: 5 } });
    const read = (before?: string) => store.transaction({ project, readOnly: true }, db => history(db, project, before));
    const initial = await read();
    assert.ok(initial.events.length >= 2);
    assert.equal(Object.keys(initial.checkpoints).length, 1);
    for (const e of initial.events) {
      assert.equal(e.boundary, initial.events[0].id);
      assert.equal(initial.checkpoints[e.frame!].jobs[0].status, 'queued');
    }
    await assert.rejects(store.transaction({ project }, async db => {
      await cancel(db, project);
      throw Error('rollback');
    }), /rollback/);
    assert.deepEqual(await read(), initial);
    await store.transaction({ project }, async db => {
      await db.query('INSERT INTO events(project_id,generation,message) VALUES($1,1,$2)', [project, 'Legacy event']);
      await db.query("UPDATE jobs SET input=$1,lease_hash=$2", [{ instructions: 'private-value' }, 'private-hash']);
      await appendEvent(db, project, 1, 'No operational change');
    });
    const reused = await read();
    assert.equal(reused.events[0].frame, initial.events[0].frame);
    assert.equal(reused.events[1].frame, undefined);
    assert.doesNotMatch(JSON.stringify(reused), /private-/);
    await store.transaction({ project }, db => cancel(db, project));
    await store.transaction({ project }, db => requestRevision(db, project, 'Start again'));
    await store.transaction({ project }, async db => {
      for (let i = 0; i < 215; i++) await appendEvent(db, project, 2, 'Update ' + i);
    });
    const head = await read();
    assert.equal(head.events[0].message, 'Update 214');
    assert.equal(Object.keys(head.checkpoints).length, 1);
    await store.transaction({ project }, db => cancel(db, project));
    const ids = new Set<string>();
    let page = head;
    for (;;) {
      for (const event of page.events) {
        assert.equal(ids.has(event.id), false);
        ids.add(event.id);
        if (event.message === 'Legacy event') continue;
        const state = page.checkpoints[event.frame!];
        assert.equal(state.phase, event.message === 'Owner cancelled this run' ? 'cancelled' : 'planning');
        assert.equal(state.jobs[0].status, state.phase === 'cancelled' ? 'cancelled' : 'queued');
      }
      if (!page.before) break;
      page = await read(page.before);
    }
    assert.ok(ids.size > 215);
    assert.equal(ids.has((await read()).events[0].id), false);
    for (const event of initial.events) assert.ok(ids.has(event.id));
    const final = await read();
    await store.stop();
    store = await LocalStore.open(root);
    assert.deepEqual(await read(), final);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
