// Maintenance entry point only. Never import this from a coordinator or runner.
import pg from 'pg';
import { migrate, transaction, type Database } from './db.js';
import { control, dispatchState } from './control.js';
import { appendEvent } from './history.js';

async function checkTarget(db: Database, name: string) {
  const { rows: [row] } = await db.query(`SELECT current_database() AS name,
    current_schema() = 'public' AND to_regclass('public.projects') IS NOT NULL
    AND to_regclass('public.company_control') IS NOT NULL AS workspace,
    NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid()) AS offline`);
  if (row.name !== name || !row.offline || !row.workspace) throw Error();
}

async function seal(db: Database, name: string) {
  await checkTarget(db, name);
  const state = await dispatchState(db);
  if (!state.paused || state.keep) await control(db, { version: state.version, paused: true });

  // Session deletion also drops GitHub bindings and unused phone codes.
  const removed: Record<string, number | null> = {};
  for (const table of ['sessions', 'report_sessions', 'github_challenges', 'phones',
    'enrollment_codes', 'device_pairings', 'wiki_grants']) {
    removed[table] = (await db.query('DELETE FROM ' + table)).rowCount;
  }
  const runners = await db.query('UPDATE runners SET revoked=true WHERE NOT revoked');
  const schedules = await db.query(`UPDATE recurring_work SET state='stopped',version=gen_random_uuid()
    WHERE state='active'`);

  // Never recycle a restored lease or automatically dispatch a queued assignment.
  const jobs = await db.query(`UPDATE jobs SET status='failed', lease_hash=NULL, lease_until=NULL,
    error='Offline restore. Check external results and revise computer assignments.'
    WHERE status IN ('running','queued') RETURNING project_id,generation`);
  const blocked = await db.query(`UPDATE projects p SET phase='blocked',updated_at=now()
    WHERE (id,generation) IN (SELECT * FROM unnest($1::uuid[],$2::integer[]))
    RETURNING id,generation`, [jobs.rows.map(j => j.project_id), jobs.rows.map(j => j.generation)]);
  for (const room of blocked.rows) {
    await appendEvent(db, room.id, room.generation, 'Offline restore blocked outstanding work. Review results before restarting.');
  }

  // A queued item in the snapshot could already have reached GitHub.
  const pending = await db.query(`UPDATE github_threads SET state='uncertain',attempt=gen_random_uuid()
    WHERE state IN ('queued','working','reconcile','uncertain')`);
  await db.query('UPDATE github_threads SET scan_attempt=NULL WHERE scan_attempt IS NOT NULL');
  return { paused: true, removed, revokedRunners: runners.rowCount, stoppedSchedules: schedules.rowCount,
    interruptedJobs: jobs.rowCount, receiptsToCheck: pending.rowCount };
}

const [flag, name, ...extra] = process.argv.slice(2);
if (flag !== '--seal-offline' || !/^swarm_restore_[a-z0-9_]{1,48}$/.test(name ?? '') ||
    extra.length || name !== process.env.PGDATABASE || !process.env.PGHOST || process.env.DATABASE_URL) {
  console.error('Use an isolated restored copy. Set PGHOST and PGDATABASE, unset DATABASE_URL and pass --seal-offline swarm_restore_<name> matching PGDATABASE.');
  process.exitCode = 1;
} else {
  const target = new pg.Pool({ max: 1, connectionTimeoutMillis: 5000, options: '-c search_path=public' });
  try {
    await checkTarget(target, name);
    await migrate(target);
    console.log(JSON.stringify(await transaction(target, db => seal(db, name))));
  } catch {
    console.error('Restore not sealed. Keep it offline. Check the database, schema, permissions and other clients before retrying.');
    process.exitCode = 1;
  } finally {
    await target.end();
  }
}
