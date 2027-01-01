import { createHash } from 'node:crypto';
import { kept, type ControlPreview, type RoomImpact } from '../shared/impact.js';
import type { Database } from './db.js';
import { projectWithUsage } from './budgets.js';

// Read only the operational fields shown to the owner. The catalog may span
// portable packages, which cannot publish coordination issues locally.
export async function affectedRooms(db: Database, scope: { local?: boolean; runnerId?: string } = {}): Promise<RoomImpact[]> {
  const { local, runnerId } = scope;
  const pending = "status IN ('running','queued')" + (runnerId ? ' AND runner_id=$1' : '');
  const params = runnerId ? [runnerId] : [];
  const jobs = await db.query<RoomImpact['jobs'][number] & { project_id: string }>(`
    SELECT project_id,id,label,runner_id AS "runnerId",attempt,adapter,status,
      input->'employee'->>'id' AS "employeeId",input->'employee'->>'name' AS employee
    FROM jobs WHERE ${pending} ORDER BY status DESC,id`, params);
  const threads = local || runnerId ? [] : (await db.query<RoomImpact['threads'][number] & { project_id: string }>(`
    SELECT t.project_id,t.id,t.task_id AS task,t.generation,t.state FROM github_threads t
    JOIN projects p ON p.id=t.project_id
    WHERE t.state='working' OR (p.generation=t.generation AND p.phase IN ('executing','blocked')
      AND t.state IN ('queued','reconcile')) ORDER BY t.id`)).rows;
  if (!jobs.rows.length && !threads.length) return [];
  const projects = await db.query<{
    id: string; name: string; generation: number; used: string | number; attempts: number | null; minutes: number;
  }>(`SELECT id,generation,setup->>'name' AS name,used,
      CAST(setup->'limits'->>'attempts' AS integer) AS attempts,
      CAST(setup->'limits'->>'minutes' AS integer) AS minutes FROM (${projectWithUsage}) p
      ${runnerId ? 'WHERE p.id IN (SELECT project_id FROM jobs WHERE ' + pending + ')' : ''}`, params);
  const rooms = new Map<string, RoomImpact>();
  for (const project of projects.rows) rooms.set(project.id, {
    id: project.id, name: project.name, generation: project.generation,
    budget: project.attempts === null ? undefined : {
      attempts: project.attempts, minutes: project.minutes, used: Number(project.used),
    },
    jobs: [], threads: [],
  });
  for (const { project_id, ...job } of jobs.rows) rooms.get(project_id)!.jobs.push(job);
  for (const { project_id, ...thread } of threads) rooms.get(project_id)!.threads.push(thread);
  return [...rooms.values()].filter(room => room.jobs.length || room.threads.length);
}

export function impact(state: Pick<ControlPreview, 'version' | 'paused' | 'keep'>, rooms: RoomImpact[]): ControlPreview {
  // Same totals can conceal a different assignment or a changed run budget.
  // Bind a reviewed snapshot to the actual queue, independent of package order.
  rooms.sort((a, b) => a.id.localeCompare(b.id));
  let active = 0, queued = 0, publishing = 0;
  for (const room of rooms) {
    for (const job of room.jobs) {
      if (job.status === 'running') active++;
      else queued++;
    }
    publishing += room.threads.filter(thread => thread.state === 'working').length;
  }
  const { paused, version } = state;
  // Progress in the exempt run must not prevent a resume of other rooms.
  const affected = rooms.filter(room => !kept(state, room));
  const preview = createHash('sha256').update(JSON.stringify([version, paused, affected])).digest('hex');
  return { ...state, active, queued, publishing, rooms, preview, selective: true };
}
