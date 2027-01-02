import { createHash } from 'node:crypto';
import { kept, type RoomImpact, type RunnerPreview } from '../shared/impact.js';
import { dispatchState } from './control.js';
import { affectedRooms } from './impact.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export const runnerControlSchema = `
  CREATE TABLE IF NOT EXISTS runner_control_changes (
    runner_id uuid NOT NULL REFERENCES runners(id), version integer NOT NULL,
    paused boolean NOT NULL, changed_at timestamptz NOT NULL,
    PRIMARY KEY(runner_id,version)
  );`;

export type RunnerControl = { paused: boolean; version: number };
export type RunnerChange = RunnerControl & { preview?: string };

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

async function runnerControl(db: Database, id: string): Promise<RunnerControl> {
  const { rows: [current] } = await db.query<RunnerControl & { revoked: boolean }>(
    `SELECT r.revoked,COALESCE(c.paused,false) AS paused,COALESCE(c.version,0) AS version
      ${runnerState} WHERE r.id=$1`, [id]);
  requireCondition(current, 'Runner not found', 404);
  requireCondition(!current.revoked, 'This computer has been revoked.');
  return { version: current.version, paused: current.paused };
}

async function queue(db: Database, id: string, state: RunnerControl, localRooms?: RoomImpact[]): Promise<RunnerPreview> {
  const company = await dispatchState(db);
  const rooms = (localRooms ?? await affectedRooms(db, { runnerId: id })).map(room => ({
    ...room, companyHold: company.paused && !kept(company, room),
  })).sort((a, b) => a.id.localeCompare(b.id));
  let active = 0, queued = 0;
  for (const room of rooms) {
    for (const job of room.jobs) {
      if (job.status === 'running') active++;
      else queued++;
    }
  }
  // Bind the decision to this enrollment even for an empty queue. Include
  // holds on these rooms without disclosing unrelated company exceptions.
  const preview = createHash('sha256').update(JSON.stringify([id, state, rooms])).digest('hex');
  return { runnerId: id, ...state, active, queued, rooms, preview };
}

export async function previewRunner(db: Database, id: string, localRooms?: RoomImpact[]) {
  return queue(db, id, await runnerControl(db, id), localRooms);
}

// Both verification and the write run under the coordinator transaction lock
// or portable store queue. Older clients still require the exact version.
export async function changeRunner(db: Database, id: string, change: RunnerChange, local?: boolean | RoomImpact[]) {
  const current = await runnerControl(db, id);
  requireCondition(change.version === current.version && change.paused !== current.paused,
    'Computer controls changed. Refresh before trying again.');
  const reviewed = change.preview ? await queue(db, id, current, Array.isArray(local) ? local : undefined) : undefined;
  requireCondition(!reviewed || change.preview === reviewed.preview,
    'The affected work changed. Refresh the preview and check this computer again.');
  if (!change.paused) {
    const busy = reviewed ? reviewed.active > 0 : typeof local === 'boolean' ? local : await outstanding(db, id);
    requireCondition(!busy,
      'Wait for this computer’s outstanding leases to expire before resuming.');
  }
  const version = current.version + 1;
  await db.query(`INSERT INTO runner_control_changes(runner_id,version,paused,changed_at) VALUES($1,$2,$3,$4)`,
    [id, version, change.paused, new Date().toISOString()]);
  return { version, paused: change.paused };
}

// Normal revocation verifies the same queue the owner saw. Urgent revocation
// remains possible even if a package is unreadable or the queue keeps moving.
export async function revokeRunner(db: Database, id: string, preview?: string, localRooms?: RoomImpact[]) {
  if (preview) {
    const current = await previewRunner(db, id, localRooms);
    requireCondition(preview === current.preview, 'The affected work changed. Refresh the preview or revoke immediately.');
  }
  const updated = await db.query('UPDATE runners SET revoked=true WHERE id=$1', [id]);
  requireCondition(updated.rowCount, 'Runner not found', 404);
}
