import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import type { AgentMode } from '../shared/protocol.js';
import type { RunUsage, RunnerView } from '../shared/views.js';

type Source = { runnerId: string; adapter: string; mode: AgentMode };
type Setup = { providers?: Pick<RunnerView, 'id' | 'adapters'>[]; limits?: object };
const pageSize = 8;

// Read the immutable reservation, not the job's current runner or its latest
// result. A transfer or retry can change both while leaving the old slot spent.
export async function runUsage(db: Database, project: string, generation: number, page: number): Promise<RunUsage> {
  const { rows: [run] } = await db.query<{ generation: number; setup: Setup }>(
    'SELECT generation,setup FROM projects WHERE id=$1', [project]);
  requireCondition(run, 'Project not found', 404);
  requireCondition(run.generation === generation, 'The run changed. Reopen the budget.');
  requireCondition(run.setup.limits, 'This run has no attempt ledger.');
  const { rows } = await db.query<Source & { used: number | string; repeats: number | string }>(`
    SELECT runner_id AS "runnerId",adapter,mode,count(*) AS used,
      count(CASE WHEN attempt>1 THEN 1 END) AS repeats
    FROM agent_attempts WHERE project_id=$1 AND generation=$2
    GROUP BY runner_id,adapter,mode ORDER BY used DESC,runner_id,adapter,mode`, [project, generation]);
  const groups = rows.map(row => {
    const runner = run.setup.providers?.find(item => item.id === row.runnerId);
    const provider = runner?.adapters.find(item => item.name === row.adapter)?.manifest?.provider;
    return { ...row, provider, used: Number(row.used), repeats: Number(row.repeats) };
  });
  const total = groups.reduce((sum, group) => sum + group.used, 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  requireCondition(page >= 0 && page < pages, 'Attempt page not found', 404);
  const { rows: attempts } = await db.query<Source & {
    jobId: string; taskId: string | null; employee: string | null; attempt: number;
    startedAt: Date | string; deadline: Date;
  }>(`
    SELECT a.runner_id AS "runnerId",a.adapter,a.mode,a.job_id AS "jobId",a.attempt,
      a.started_at AS "startedAt",a.deadline,j.task_id AS "taskId",j.input->'employee'->>'name' AS employee
    FROM agent_attempts a JOIN jobs j ON j.id=a.job_id AND j.project_id=a.project_id AND j.generation=a.generation
    WHERE a.project_id=$1 AND a.generation=$2
    ORDER BY a.started_at DESC,a.job_id DESC,a.attempt DESC LIMIT $3 OFFSET $4`,
  [project, generation, pageSize, page * pageSize]);
  return { generation, groups, total, page, pages, attempts: attempts.map(row => ({
    ...row, startedAt: new Date(row.startedAt).toISOString(), deadline: row.deadline.toISOString(),
  })) };
}
