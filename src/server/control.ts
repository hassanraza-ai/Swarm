import type { RoomImpact } from '../shared/impact.js';
import { affectedRooms, impact } from './impact.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import type { CompanyControl } from '../shared/views.js';

export const controlSchema = `
  CREATE TABLE IF NOT EXISTS company_control (
    singleton integer PRIMARY KEY, version integer NOT NULL, paused boolean NOT NULL
  );
  INSERT INTO company_control(singleton,version,paused) VALUES(1,0,false)
    ON CONFLICT(singleton) DO NOTHING;
  CREATE TABLE IF NOT EXISTS control_history (
    version integer PRIMARY KEY, paused boolean NOT NULL, changed_at timestamptz NOT NULL,
    active integer NOT NULL, queued integer NOT NULL, publishing integer NOT NULL
  );`;

export type ControlChange = Pick<CompanyControl, 'version' | 'paused'> & { preview?: string };
export type Counts = Pick<CompanyControl, 'active' | 'queued' | 'publishing'>;

export async function dispatchState(db: Database) {
  const { rows: [state] } = await db.query<ControlChange>('SELECT version,paused FROM company_control WHERE singleton=1');
  requireCondition(state, 'Company dispatch state is unavailable.', 503);
  return state;
}

export async function countWork(db: Database): Promise<Counts> {
  const { rows: [counts] } = await db.query<Counts>(`
    SELECT (SELECT count(*) FROM jobs WHERE status='running') AS active,
      (SELECT count(*) FROM jobs WHERE status='queued') AS queued,
      (SELECT count(*) FROM github_threads WHERE state='working') AS publishing`);
  return { active: Number(counts.active), queued: Number(counts.queued), publishing: Number(counts.publishing) };
}

export async function previewControl(db: Database, rooms?: RoomImpact[]) {
  return impact(await dispatchState(db), rooms ?? await affectedRooms(db));
}

export async function control(db: Database, change?: ControlChange, local?: Counts | RoomImpact[]): Promise<CompanyControl> {
  const state = await dispatchState(db);
  const reviewed = change?.preview ? impact(state, Array.isArray(local) ? local : await affectedRooms(db)) : undefined;
  const counts = reviewed ?? (local && !Array.isArray(local) ? local : await countWork(db));
  if (!change) return { ...state, ...counts };
  requireCondition(change.version === state.version && change.paused !== state.paused,
    'The company controls changed. Refresh before trying again.');
  requireCondition(!reviewed || change.preview === reviewed.preview,
    'The affected work changed. Refresh the preview and review it again.');
  requireCondition(change.paused || !counts.active, 'Wait for outstanding leases to expire before resuming.');
  const version = state.version + 1;
  await db.query('UPDATE company_control SET version=$1,paused=$2 WHERE singleton=1', [version, change.paused]);
  await db.query(`INSERT INTO control_history(version,paused,changed_at,active,queued,publishing)
    VALUES($1,$2,$3,$4,$5,$6)`,
  [version, change.paused, new Date().toISOString(), counts.active, counts.queued, counts.publishing]);
  return { active: counts.active, queued: counts.queued, publishing: counts.publishing, version, paused: change.paused };
}
