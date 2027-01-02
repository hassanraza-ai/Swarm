import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { Digest } from '../src/server/digest.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { agentModes } from '../src/shared/protocol.js';

const hour = 3600000;
const start = Date.parse('2026-05-01T00:00:00Z');
const stamp = (hours: number) => new Date(start + hours * hour).toISOString();
const marker = 'PRIVATE-CHECKPOINT-MARKER';

async function frame(db: Database, project: string, hours: number, phase: string | null, generation = 1) {
  const { rows: [{ id }] } = await db.query(
    'INSERT INTO events(project_id,generation,message,created_at) VALUES($1,$2,$3,$4) RETURNING id',
    [project, generation, marker, stamp(hours)]);
  if (phase) await db.query('INSERT INTO event_checkpoints(event_id,boundary,frame_id,snapshot) VALUES($1,$1,$1,$2)',
    [id, JSON.stringify({ phase, private: marker })]);
}

async function exercise(db: Database, project: string, local: boolean) {
  await db.query("UPDATE projects SET phase='blocked',generation=2 WHERE id=$1", [project]);
  await frame(db, project, -10, 'review');
  await frame(db, project, -1, 'blocked');
  await frame(db, project, 1, 'executing');
  await frame(db, project, 2, 'delivered');
  await frame(db, project, 3, 'delivered');
  await frame(db, project, 4, 'planning', 2);
  await frame(db, project, 21, 'blocked', 2);
  await frame(db, project, 22, 'blocked', 2);
  const { rows: [{ id: job }] } = await db.query('SELECT id FROM jobs WHERE project_id=$1 LIMIT 1', [project]);
  for (const [attempt, hours] of [[1, -1], [2, 0], [3, 19], [4, 25]]) {
    await db.query(`INSERT INTO agent_attempts(project_id,generation,job_id,attempt,runner_id,adapter,mode,started_at,deadline)
      VALUES($1,1,$2,$3,$4,'demo','implement',$5,$6)`, [project, job, attempt, localRunnerId, stamp(hours), stamp(hours+1)]);
    if (attempt !== 3) await db.query('INSERT INTO attempt_measurements(job_id,attempt,estimate_usd) VALUES($1,$2,$3)',
      [job, attempt, attempt === 2 ? 0 : 55]);
  }
  for (const accepted of [-1, 0, 19, 25]) {
    await db.query(`INSERT INTO deliverable_revisions(project_id,id,revision,generation,title,format,content,criteria,
      digest,author,created_at,accepted_at) VALUES($1,$2,1,1,$3,'report',$3,$3,$3,$3,$4,$4)`,
    [project, randomUUID(), marker, stamp(accepted)]);
  }
  const read = async () => {
    const report = new Digest(start + 24 * hour);
    await report.include(db, local);
    return report.result();
  };
  const snapshot = await read();
  assert.deepEqual(await read(), snapshot);
  assert.equal(snapshot.start, stamp(0));
  assert.equal(snapshot.end, stamp(24));
  assert.ok(!JSON.stringify(snapshot).includes(marker));
  assert.equal(snapshot.used, 2);
  assert.equal(snapshot.repeats, 2);
  assert.deepEqual(snapshot.metrics, { estimateUsd: { reports: 1, value: 0 } });
  const [room] = snapshot.rooms;
  assert.equal(room.blockedMs, 4 * hour);
  assert.equal(room.deliveries, 1);
  assert.equal(room.accepted, 2);
  assert.equal(room.decision, 'unblock');
  assert.equal(room.incomplete, false);
  await frame(db, project, 23, null, 2);
  const [partial] = (await read()).rooms;
  assert.equal(partial.blockedMs, 3 * hour);
  assert.equal(partial.incomplete, true);
}

test('daily digest clips overlapping runs, counts one delivery and preserves unknown costs in a portable project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-digest-'));
  const store = await LocalStore.open(root);
  try {
    await store.setLocalRunner({ name: 'PC', publisher: true, slots: 1, adapters: [{ name: 'demo', modes: [...agentModes] }] });
    const project = await store.createProject({ name: 'Reports', repository: 'local', branch: 'main', objective: marker,
      constraints: '', lead: { runnerId: localRunnerId, adapter: 'demo' }, runnerIds: [localRunnerId], publisherId: localRunnerId });
    await store.transaction({ project }, db => exercise(db, project, true));
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('daily digest on PostgreSQL includes prior state, one decision per room and no private content', { skip: !connectionString }, async () => {
  const schema = 'daily_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    await transaction(pool, async db => {
      const project = randomUUID();
      await db.query("INSERT INTO runners(id,token_hash,registration) VALUES($1,'test','{}')", [localRunnerId]);
      await db.query("INSERT INTO projects(id,phase,setup) VALUES($1,'planning',$2)", [project, { name: 'Report', objective: marker }]);
      await db.query("INSERT INTO jobs(id,project_id,generation,mode,label,runner_id) VALUES($1,$2,1,'implement',$3,$4)",
        [randomUUID(), project, marker, localRunnerId]);
      await exercise(db, project, false);
      const second = randomUUID();
      await db.query("INSERT INTO projects(id,phase,setup) VALUES($1,'review',$2)", [second, { name: 'Next' }]);
      await frame(db, second, -2, 'delivered');
      await frame(db, second, 2, 'delivered');
      await frame(db, second, 4, 'review');
      const digest = new Digest(start + 24 * hour);
      await digest.include(db, false);
      const other = digest.result().rooms[1];
      assert.equal(other.decision, 'approve');
      assert.equal(other.deliveries, 0);
      assert.equal(other.blockedMs, 0);
      assert.equal(other.used, 0);
    });
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
