import type { Allocation } from '../shared/staff-usage.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import type { Measurement } from '../shared/metering.js';
import type { AgentMode, AdapterManifest } from '../shared/protocol.js';
import type { RunUsage, RunnerView, ReportedUsage } from '../shared/views.js';

type Source = { runnerId: string; adapter: string; mode: AgentMode };
type Setup = { providers?: Pick<RunnerView, 'id' | 'adapters'>[]; limits?: object };
const pageSize = 8;

// Called inside the same transaction as completion after lease validation.
// Invalid completions roll back their measurements along with the result.
export async function recordUsage(db: Database, job: string, attempt: number,
  manifest: AdapterManifest | undefined, usage: Measurement) {
  requireCondition(manifest?.provider === usage.provider &&
    (usage.provider !== 'opencode' || (manifest.opencode && usage.requests <= manifest.opencode.maxRequests)),
  'Usage does not match the approved provider', 422);
  await db.query(`INSERT INTO attempt_measurements(job_id,attempt,tokens,model_requests,estimate_usd)
    VALUES($1,$2,$3,$4,$5)`, [job, attempt, 'tokens' in usage ? usage.tokens ?? null : null,
    usage.provider === 'opencode' ? usage.requests : null, usage.provider === 'claude' ? usage.estimateUsd : null]);
}

// PostgreSQL returns bigint and aggregate numeric columns as strings.
type Numeric = string | number;
type Values = { tokens: Numeric | null; requests: Numeric | null; usd: Numeric | null };
function measured({ tokens, requests, usd }: Values, counts?: Values) {
  const metrics: ReportedUsage = {};
  if (tokens != null) metrics.tokens = { value: Number(tokens), reports: Number(counts?.tokens ?? 1) };
  if (requests != null) metrics.requests = { value: Number(requests), reports: Number(counts?.requests ?? 1) };
  if (usd != null) metrics.estimateUsd = { value: Number(usd), reports: Number(counts?.usd ?? 1) };
  return Object.keys(metrics).length ? { metrics } : {};
}

// Read the immutable reservation, not the job's current runner or its latest
// result. A transfer or retry can change both while leaving the old slot spent.
export async function runUsage(db: Database, project: string, generation: number, page: number): Promise<RunUsage> {
  const { rows: [run] } = await db.query<{ generation: number; setup: Setup }>(
    'SELECT generation,setup FROM projects WHERE id=$1', [project]);
  requireCondition(run, 'Project not found', 404);
  requireCondition(run.generation === generation, 'The run changed. Reopen the budget.');
  requireCondition(run.setup.limits, 'This run has no attempt ledger.');
  const { rows } = await db.query<Source & Values & {
    used: Numeric; repeats: Numeric; tc: Numeric; rc: Numeric; uc: Numeric;
  }>(`
    SELECT a.runner_id AS "runnerId",a.adapter,a.mode,count(*) AS used,
      count(CASE WHEN a.attempt>1 THEN 1 END) AS repeats,
      sum(m.tokens) AS tokens, sum(m.model_requests) AS requests, sum(m.estimate_usd) AS usd,
      count(m.tokens) AS tc, count(m.model_requests) AS rc, count(m.estimate_usd) AS uc
    FROM agent_attempts a LEFT JOIN attempt_measurements m ON m.job_id=a.job_id AND m.attempt=a.attempt
    WHERE a.project_id=$1 AND a.generation=$2
    GROUP BY a.runner_id,a.adapter,a.mode ORDER BY used DESC,a.runner_id,a.adapter,a.mode`, [project, generation]);
  const groups = rows.map(row => {
    const { runnerId, adapter, mode } = row;
    const runner = run.setup.providers?.find(item => item.id === runnerId);
    const provider = runner?.adapters.find(item => item.name === adapter)?.manifest?.provider;
    return { runnerId, adapter, mode, provider, used: Number(row.used), repeats: Number(row.repeats),
      ...measured(row, { tokens: row.tc, requests: row.rc, usd: row.uc }) };
  });
  const total = groups.reduce((sum, group) => sum + group.used, 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  requireCondition(page >= 0 && page < pages, 'Attempt page not found', 404);
  const { rows: attempts } = await db.query<Source & Values & {
    jobId: string; taskId: string | null; employee: string | null; attempt: number;
    startedAt: Date | string; deadline: Date;
  }>(`
    SELECT a.runner_id AS "runnerId",a.adapter,a.mode,a.job_id AS "jobId",a.attempt,
      a.started_at AS "startedAt",a.deadline,j.task_id AS "taskId",j.input->'employee'->>'name' AS employee,
      m.tokens,m.model_requests AS requests,m.estimate_usd AS usd
    FROM agent_attempts a JOIN jobs j ON j.id=a.job_id AND j.project_id=a.project_id AND j.generation=a.generation
    LEFT JOIN attempt_measurements m ON m.job_id=a.job_id AND m.attempt=a.attempt
    WHERE a.project_id=$1 AND a.generation=$2
    ORDER BY a.started_at DESC,a.job_id DESC,a.attempt DESC LIMIT $3 OFFSET $4`,
  [project, generation, pageSize, page * pageSize]);
  return { generation, groups, total, page, pages, attempts: attempts.map(({ tokens, requests, usd, ...row }) => ({
    ...row, ...measured({ tokens, requests, usd }), startedAt: new Date(row.startedAt).toISOString(), deadline: row.deadline.toISOString(),
  })) };
}

// Attribute implementation and review to the approved revision. Planning
// happens before that decision. Only aggregates leave this query.
export async function allocations(db: Database): Promise<Allocation[]> {
  const { rows } = await db.query<Pick<Allocation, 'project' | 'name' | 'employee' | 'person' | 'department' | 'label'> &
    Values & { used: Numeric; repeats: Numeric; tc: Numeric; rc: Numeric; uc: Numeric; version: number | null }>(`
    SELECT a.project_id AS project,p.setup->>'name' AS name,
      j.input->'employee'->>'id' AS employee,j.input->'employee'->>'name' AS person,
      d.department_id AS department,d.name AS label,d.version,count(*) AS used,
      count(CASE WHEN a.attempt>1 THEN 1 END) AS repeats,
      sum(m.tokens) AS tokens,sum(m.model_requests) AS requests,sum(m.estimate_usd) AS usd,
      count(m.tokens) AS tc,count(m.model_requests) AS rc,count(m.estimate_usd) AS uc
    FROM agent_attempts a JOIN projects p ON p.id=a.project_id
    JOIN jobs j ON j.id=a.job_id AND j.project_id=a.project_id AND j.generation=a.generation
    LEFT JOIN revisions r ON r.project_id=a.project_id AND r.generation=a.generation
      AND r.approved AND a.mode IN ('implement','review')
    LEFT JOIN department_runs d ON d.revision_id=r.id
    LEFT JOIN attempt_measurements m ON m.job_id=a.job_id AND m.attempt=a.attempt
    GROUP BY a.project_id,p.setup->>'name',j.input->'employee'->>'id',j.input->'employee'->>'name',
      d.department_id,d.name,d.version`);
  return rows.map(({ tokens, requests, usd, tc, rc, uc, used, repeats, ...row }) => ({
    ...row, used: Number(used), repeats: Number(repeats),
    ...measured({ tokens, requests, usd }, { tokens: tc, requests: rc, usd: uc }),
  }));
}
