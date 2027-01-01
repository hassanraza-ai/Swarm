import { interrupted, type RoomImpact } from '../shared/impact.js';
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
  );
  CREATE TABLE IF NOT EXISTS control_exceptions (
    version integer PRIMARY KEY REFERENCES control_history(version),
    project_id uuid NOT NULL, generation integer NOT NULL, name text NOT NULL
  );`;

type State = Pick<CompanyControl, 'version' | 'paused' | 'keep'>;
export type ControlChange = Pick<State, 'version' | 'paused'> & {
  preview?: string; keep?: { id: string; generation: number };
};
export type Counts = Pick<CompanyControl, 'active' | 'queued' | 'publishing'>;

const authority = 'company_control c LEFT JOIN control_exceptions x ON x.version=c.version';
// The caller joins projects as p. Apply the identical scope to lease selection,
// GitHub queue selection and the last permission check before an external write.
export const canDispatch = `EXISTS (SELECT 1 FROM ${authority} WHERE c.singleton=1 AND
  (NOT c.paused OR (x.project_id=p.id AND x.generation=p.generation)))`;

export async function dispatchState(db: Database): Promise<State> {
  const { rows: [row] } = await db.query<ControlChange & {
    project_id: string | null; generation: number; name: string;
  }>(`SELECT c.version,c.paused,x.project_id,x.generation,x.name FROM ${authority} WHERE c.singleton=1`);
  requireCondition(row, 'Company dispatch state is unavailable.', 503);
  return { version: row.version, paused: row.paused, ...(row.paused && row.project_id &&
    { keep: { id: row.project_id, generation: row.generation, name: row.name } }) };
}

export async function pausedFor(db: Database, id: string, generation: number) {
  const state = await dispatchState(db);
  return state.paused && !(state.keep?.id === id && state.keep.generation === generation);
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
  const stopAll = change.paused && !change.keep;
  requireCondition(change.version === state.version && (change.paused !== state.paused || (stopAll && state.keep)),
    'The company controls changed. Refresh before trying again.');
  requireCondition(!reviewed || change.preview === reviewed.preview,
    'The affected work changed. Refresh the preview and review it again.');
  let keep: State['keep'];
  if (change.keep) {
    requireCondition(change.paused && !state.paused && reviewed, 'Review the run before selecting a pause exception.');
    const { id, generation } = change.keep;
    const room = reviewed.rooms.find(r => r.id === id && r.generation === generation);
    requireCondition(room && (room.jobs.length || room.threads.some(t => t.generation === generation)),
      'Select a current run with pending work.');
    keep = { id, generation, name: room.name };
  }
  if (!change.paused) {
    requireCondition(!state.keep || reviewed, 'Review the affected rooms before resuming.');
    const draining = reviewed ? interrupted(reviewed) : counts.active;
    requireCondition(!draining, 'Wait for outstanding leases to expire before resuming.');
  }
  const version = state.version + 1;
  await db.query('UPDATE company_control SET version=$1,paused=$2 WHERE singleton=1', [version, change.paused]);
  await db.query(`INSERT INTO control_history(version,paused,changed_at,active,queued,publishing)
    VALUES($1,$2,$3,$4,$5,$6)`,
  [version, change.paused, new Date().toISOString(), counts.active, counts.queued, counts.publishing]);
  if (keep) await db.query('INSERT INTO control_exceptions(version,project_id,generation,name) VALUES($1,$2,$3,$4)',
    [version, keep.id, keep.generation, keep.name]);
  return { active: counts.active, queued: counts.queued, publishing: counts.publishing,
    version, paused: change.paused, ...(keep && { keep }) };
}
