import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from '../src/server/db.js';
import { flushPublication } from '../src/server/mailbox.js';
import { planSchema, projectSetup } from '../src/shared/protocol.js';

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('100 lost GitHub responses survive worker exit, a stale completion and competing coordinators', {
  skip: !connectionString, timeout: 60_000,
}, async () => {
  const schema = 'handoff_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  async function worker(mode: 'crash' | 'recover') {
    const script = fileURLToPath(new URL('./fixtures/handoff-worker.mjs', import.meta.url));
    const child = spawn(process.execPath, [script, schema, mode], {
      env: { SWARM_TEST_DATABASE_URL: connectionString, SystemRoot: process.env.SystemRoot },
      stdio: ['ignore', 'ignore', 'inherit'], timeout: 30_000,
    });
    const [exit] = await once(child, 'exit');
    assert.equal(exit, mode === 'crash' ? 42 : 0);
  }
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const runnerId = randomUUID();
    const agent = { runnerId, adapter: 'reference' };
    const setup = projectSetup.parse({ name: 'Recovery', repository: 'https://github.com/fixture/swarm',
      branch: 'main', objective: 'Export visible columns', constraints: '', runnerIds: [runnerId], lead: agent, publisherId: runnerId });
    const plan = planSchema.parse({ summary: 'CSV', teams: [{ id: 'team', name: 'Web', mission: 'Export' }],
      roles: [{ id: 'dev', team: 'team', title: 'Developer', agent }],
      tasks: [{ id: 'csv', title: 'CSV', role: 'dev', instructions: 'Export', dependsOn: [], acceptance: ['Visible columns'] }],
      checks: [{ executable: 'node', args: ['--version'] }] });
    await pool.query(`CREATE TABLE simulated_comments(issue integer,body text);
      CREATE TABLE releases(project_id uuid);`);
    await pool.query("INSERT INTO runners(id,token_hash,registration) VALUES($1,'fixture','{}')", [runnerId]);
    await pool.query(`INSERT INTO projects(id,setup,phase,decisions)
      SELECT gen_random_uuid(),$1,'executing','[{"question":"Columns?","answer":"Visible only"}]'
      FROM generate_series(1,100)`, [setup]);
    await pool.query(`INSERT INTO revisions(id,project_id,generation,number,plan,approved)
      SELECT gen_random_uuid(),id,1,1,$1,true FROM projects`, [plan]);
    await pool.query(`INSERT INTO jobs(id,project_id,generation,mode,label,runner_id,task_id,status,attempt,result)
      SELECT gen_random_uuid(),id,1,'implement','CSV',$1,'csv','done',1,
        jsonb_build_object('task','csv','sha',left(replace(id::text,'-','')||'00000000',40),
          'ref','swarm/'||id||'/1/csv/1','summary','CSV ready','checks',jsonb_build_array('unit'))
      FROM projects`, [runnerId]);
    await pool.query(`INSERT INTO github_threads(id,project_id,generation,task_id,repository,repository_id,
        title,brief,receipt,issue,state)
      SELECT gen_random_uuid(),j.project_id,1,t.task,'fixture/private','91','CSV','Brief',
        CASE WHEN t.task='csv' THEN 'Commit '||(j.result->>'sha') END,
        row_number() OVER (),CASE WHEN t.task='csv' THEN 'queued' ELSE 'posted' END
      FROM jobs j CROSS JOIN (VALUES ('$goal'),('csv')) t(task)`);

    await worker('crash');
    await migrate(pool);
    assert.equal((await pool.query("SELECT id FROM github_threads WHERE state='working'")).rowCount, 1);
    assert.equal((await pool.query('SELECT issue FROM simulated_comments')).rowCount, 1);

    // Advance lease timestamps instead of sleeping five minutes. Reserve the
    // expired operation, then let another worker recover it before we respond.
    const expire = () => pool.query("UPDATE github_threads SET started_at=now()-interval '6 minutes' WHERE state='working'");
    await expire();
    await pool.query("UPDATE github_threads SET started_at=now() WHERE state='queued'");
    let staleReleased = false;
    let recovery: PromiseSettledResult<void>[] = [];
    const stale = await flushPublication(pool, { repository: 'fixture/private', repositoryId: 91,
      async publish(item) {
        assert.ok(item.issue && item.reconcile);
        await expire();
        recovery = await Promise.allSettled([worker('recover'), worker('recover')]);
        return item.issue;
      },
    }, async () => { staleReleased = true; });
    // flushPublication treats adapter errors as ambiguous receipts. Check
    // worker exits here so a failed child cannot be mistaken for a lost reply.
    assert.ok(stale);
    assert.equal(recovery.length, 2);
    for (const outcome of recovery) if (outcome.status === 'rejected') throw outcome.reason;
    assert.equal(staleReleased, false);

    const { rows: [totals] } = await pool.query(`SELECT
      (SELECT count(*) FROM simulated_comments)::int AS writes,
      (SELECT count(DISTINCT issue) FROM simulated_comments)::int AS issues,
      (SELECT count(*) FROM releases)::int AS releases,
      (SELECT count(DISTINCT project_id) FROM releases)::int AS projects,
      (SELECT count(*) FROM jobs WHERE mode='deliver')::int AS deliveries,
      (SELECT count(DISTINCT p.id) FROM projects p
        JOIN jobs j ON j.project_id=p.id AND j.mode='deliver' AND j.status='queued'
        JOIN github_threads t ON t.project_id=p.id AND t.task_id='csv' AND t.state='confirmed'
        JOIN simulated_comments c ON c.issue=t.issue
        WHERE p.phase='verifying' AND p.decisions->0->>'answer'='Visible only'
          AND position((j.input->'commits'->0->>'sha') IN c.body)>0)::int AS matched`);
    assert.deepEqual(totals, { writes: 100, issues: 100, releases: 100, projects: 100, deliveries: 100, matched: 100 });
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
