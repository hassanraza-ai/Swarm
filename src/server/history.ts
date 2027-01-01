import { z } from 'zod';
import type { Checkpoint, HistoryPage } from '../shared/history.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export const historySchema = `
  CREATE INDEX IF NOT EXISTS events_project_idx ON events(project_id,id DESC);
  CREATE TABLE IF NOT EXISTS event_checkpoints (
    event_id bigint PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
    boundary bigint NOT NULL, frame_id bigint NOT NULL, snapshot text
  );`;

export const historyQuery = z.object({
  before: z.string().regex(/^[1-9][0-9]{0,18}$/).refine(s => s.length < 19 || s <= '9223372036854775807').optional(),
}).strict();

type Batch = { generation: number; first: string; last: string };

// Workflow calls can emit several events before changing phase, dispatching
// the next task, or committing a review. Record only the final visible state.
export async function withCheckpoints<T>(db: Database, work: (db: Database) => Promise<T>,
  onStagedActivity?: () => void) {
  const touched = new Map<string, Batch>();
  const result = await work({
    query: db.query.bind(db),
    onActivity(project, generation, id) {
      const previous = touched.get(project);
      touched.set(project, { generation, first: previous?.generation === generation ? previous.first : id, last: id });
    },
  });
  for (const [project, batch] of touched) await save(db, project, batch);
  if (touched.size) onStagedActivity?.();
  return result;
}

export async function appendEvent(db: Database, project: string, generation: number, message: string) {
  const { rows: [row] } = await db.query<{ id: string | number }>(
    'INSERT INTO events(project_id,generation,message) VALUES ($1,$2,$3) RETURNING id', [project, generation, message]);
  db.onActivity?.(project, generation, String(row.id));
}

async function save(db: Database, project: string, { generation, first, last }: Batch) {
  const scope = [project, generation];
  const { rows: [state] } = await db.query<Pick<Checkpoint, 'phase' | 'base' | 'delivered'>>(
    `SELECT phase,base,delivery->>'sha' AS delivered FROM projects WHERE id=$1 AND generation=$2`, scope);
  if (!state) return;
  const { rows: [revision] } = await db.query<NonNullable<Checkpoint['revision']>>(
    'SELECT number,approved FROM revisions WHERE project_id=$1 AND generation=$2 ORDER BY number DESC LIMIT 1', scope);
  const { rows: jobs } = await db.query<Checkpoint['jobs'][number]>(`
    SELECT id,mode,label,task_id AS "taskId",attempt,adapter,runner_id AS "runnerId",status,
      input->'employee'->>'name' AS employee,result->>'sha' AS sha
    FROM jobs WHERE project_id=$1 AND generation=$2 ORDER BY created_at,id`, scope);
  const snapshot = JSON.stringify({ ...state, revision, jobs } satisfies Checkpoint);
  // Consecutive log messages often describe the same state. Reuse its
  // immutable frame without copying the whole job list into every event.
  const { rows: [previous] } = await db.query<{ frame_id: string; snapshot: string }>(`
    SELECT c.frame_id,f.snapshot FROM events e JOIN event_checkpoints c ON c.event_id=e.id
    JOIN event_checkpoints f ON f.event_id=c.frame_id
    WHERE e.project_id=$1 AND e.generation=$2 AND e.id<$3 ORDER BY e.id DESC LIMIT 1`, [...scope, first]);
  const reuse = previous?.snapshot === snapshot;
  await db.query(`INSERT INTO event_checkpoints(event_id,boundary,frame_id,snapshot)
    SELECT id,CAST($4 AS bigint),CAST($5 AS bigint),CASE WHEN id=$4 THEN CAST($6 AS text) END FROM events
    WHERE project_id=$1 AND generation=$2 AND id BETWEEN $3 AND $4`,
  [...scope, first, last, reuse ? previous.frame_id : last, reuse ? null : snapshot]);
}

const pageSize = 24;
export async function history(db: Database, project: string, before?: string): Promise<HistoryPage> {
  const { rows } = await db.query<{
    id: string; generation: number; message: string; created_at: Date; boundary: string | null; frame_id: string | null;
  }>(`SELECT e.id,e.generation,e.message,e.created_at,c.boundary,c.frame_id FROM events e
      LEFT JOIN event_checkpoints c ON c.event_id=e.id WHERE e.project_id=$1
      ${before ? 'AND e.id<$2' : ''} ORDER BY e.id DESC LIMIT ${pageSize+1}`, before ? [project, before] : [project]);
  if (!rows.length) requireCondition((await db.query('SELECT id FROM projects WHERE id=$1', [project])).rowCount,
    'Project not found', 404);
  const events = rows.slice(0, pageSize).map(row => ({
    id: String(row.id), generation: row.generation, message: row.message, createdAt: row.created_at.toISOString(),
    ...(row.frame_id && { frame: String(row.frame_id), boundary: String(row.boundary) }),
  }));
  const ids = [...new Set(events.flatMap(e => e.frame ? [e.frame] : []))];
  const checkpoints: HistoryPage['checkpoints'] = {};
  if (ids.length) {
    const frames = await db.query<{ id: string; snapshot: string }>(`
      SELECT e.id,c.snapshot FROM events e JOIN event_checkpoints c ON e.id=c.event_id
      WHERE e.project_id=$1 AND c.snapshot IS NOT NULL AND e.id IN (${ids.map((_, i) => '$' + (i+2)).join(',')})`,
    [project, ...ids]);
    for (const row of frames.rows) checkpoints[row.id] = JSON.parse(row.snapshot);
  }
  return { events, checkpoints, ...(rows.length > pageSize && { before: events[pageSize-1].id }) };
}
