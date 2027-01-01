import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export const runnerControlSchema = `
  CREATE TABLE IF NOT EXISTS runner_control_changes (
    runner_id uuid NOT NULL REFERENCES runners(id), version integer NOT NULL,
    paused boolean NOT NULL, changed_at timestamptz NOT NULL,
    PRIMARY KEY(runner_id,version)
  );`;

export type RunnerControl = { paused: boolean; version: number };

// Scope the history to a computer's enrollment. Re-registering the built-in
// runner rotates its token but preserves the owner's pause across restarts.
export const runnerState = `FROM runners r LEFT JOIN runner_control_changes c
  ON c.runner_id=r.id AND c.version=(
    SELECT max(h.version) FROM runner_control_changes h WHERE h.runner_id=r.id
  )`;

export async function runnerPaused(db: Database, id: string) {
  const { rows } = await db.query<{ paused: boolean }>(
    'SELECT paused FROM runner_control_changes WHERE runner_id=$1 ORDER BY version DESC LIMIT 1', [id]);
  return rows[0]?.paused ?? false;
}

export async function outstanding(db: Database, id: string) {
  const { rows } = await db.query("SELECT 1 FROM jobs WHERE runner_id=$1 AND status='running' LIMIT 1", [id]);
  return rows.length > 0;
}

// Called under the coordinator transaction lock or portable store queue.
// A rapid resume must never renew a lease the runner was told to abandon.
export async function changeRunner(db: Database, id: string, change: RunnerControl, localBusy?: boolean) {
  const { rows: [current] } = await db.query<RunnerControl & { revoked: boolean }>(
    `SELECT r.revoked,COALESCE(c.paused,false) AS paused,COALESCE(c.version,0) AS version
      ${runnerState} WHERE r.id=$1`, [id]);
  requireCondition(current, 'Runner not found', 404);
  requireCondition(!current.revoked, 'This computer has been revoked.');
  requireCondition(change.version === current.version && change.paused !== current.paused,
    'Computer controls changed. Refresh before trying again.');
  if (!change.paused) {
    requireCondition(!(localBusy ?? await outstanding(db, id)),
      'Wait for this computer’s outstanding leases to expire before resuming.');
  }
  const version = current.version + 1;
  await db.query(`INSERT INTO runner_control_changes(runner_id,version,paused,changed_at) VALUES($1,$2,$3,$4)`,
    [id, version, change.paused, new Date().toISOString()]);
  return { version, paused: change.paused };
}
