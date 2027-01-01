import type { Allocation } from '../shared/staff-usage.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import type { Measurement } from '../shared/metering.js';
import type { AgentMode, AdapterManifest } from '../shared/protocol.js';
import type { RunUsage, RunnerView, ReportedUsage, CompanyUsage, UsageTotals } from '../shared/views.js';

type Source = { runnerId: string; adapter: string; mode: AgentMode };
type Setup = { providers?: Pick<RunnerView, 'id' | 'adapters'>[]; limits?: { attempts: number } };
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

type Aggregate = Values & { used: Numeric; repeats: Numeric; tc: Numeric; rc: Numeric; uc: Numeric };
const measurements = `count(*) AS used, count(CASE WHEN a.attempt>1 THEN 1 END) AS repeats,
  sum(m.tokens) AS tokens, sum(m.model_requests) AS requests, sum(m.estimate_usd) AS usd,
  count(m.tokens) AS tc, count(m.model_requests) AS rc, count(m.estimate_usd) AS uc`;
const joinMeasurements = 'LEFT JOIN attempt_measurements m ON m.job_id=a.job_id AND m.attempt=a.attempt';

function totals(row: Aggregate): UsageTotals {
  return { used: Number(row.used), repeats: Number(row.repeats),
    ...measured(row, { tokens: row.tc, requests: row.rc, usd: row.uc }) };
}

function providerFor(setup: Setup, source: Pick<Source, 'runnerId' | 'adapter'>) {
  const runner = setup.providers?.find(item => item.id === source.runnerId);
  return runner?.adapters.find(item => item.name === source.adapter)?.manifest?.provider;
}

// Read the immutable reservation, not the job's current runner or its latest
// result. A transfer or retry can change both while leaving the old slot spent.
export async function runUsage(db: Database, project: string, generation: number, page: number): Promise<RunUsage> {
  const { rows: [run] } = await db.query<{ generation: number; setup: Setup }>(
    'SELECT generation,setup FROM projects WHERE id=$1', [project]);
  requireCondition(run, 'Project not found', 404);
  requireCondition(run.generation === generation, 'The run changed. Reopen the budget.');
  requireCondition(run.setup.limits, 'This run has no attempt ledger.');
  const { rows } = await db.query<Source & Aggregate>(`
    SELECT a.runner_id AS "runnerId",a.adapter,a.mode,${measurements}
    FROM agent_attempts a ${joinMeasurements}
    WHERE a.project_id=$1 AND a.generation=$2
    GROUP BY a.runner_id,a.adapter,a.mode ORDER BY used DESC,a.runner_id,a.adapter,a.mode`, [project, generation]);
  const groups = rows.map(row => {
    const { runnerId, adapter, mode } = row;
    return { runnerId, adapter, mode, provider: providerFor(run.setup, row), ...totals(row) };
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

function add(target: UsageTotals, source: UsageTotals) {
  target.used += source.used;
  target.repeats += source.repeats;
  for (const key of ['tokens', 'requests', 'estimateUsd'] as const) {
    const entry = source.metrics?.[key];
    if (!entry) continue;
    const metrics = target.metrics ??= {};
    const sum = metrics[key] ??= { value: 0, reports: 0 };
    sum.value += entry.value;
    sum.reports += entry.reports;
  }
}

// A server reads all projects in one transaction. The portable catalog feeds
// this same accumulator one read-only package at a time under its serial queue.
export class UsageReport {
  private readonly rooms: CompanyUsage['rooms'] = [];
  private readonly providers = new Map<CompanyUsage['providers'][number]['provider'], UsageTotals>();
  private readonly employees = new Map<string | null, UsageTotals>();

  async include(db: Database) {
    const projects = await db.query<{ id: string; generation: number;
      setup: Setup & { name: string } }>(
      'SELECT id,generation,setup FROM projects');
    const current = new Map(projects.rows.map(project => {
      const { id, generation, setup } = project;
      const room = { id, generation, name: setup.name, limit: setup.limits?.attempts ?? null, used: 0, repeats: 0 };
      this.rooms.push(room);
      return [id, { room, setup }];
    }));
    // Select the pinned adapter for each reservation. A transferred job can
    // have multiple providers but still has the same employee.
    const { rows } = await db.query<Aggregate & { project: string; runnerId: string; adapter: string; employee: string | null }>(`
      SELECT a.project_id AS project,a.runner_id AS "runnerId",a.adapter,
        j.input->'employee'->>'id' AS employee,${measurements}
      FROM agent_attempts a JOIN projects p ON p.id=a.project_id AND p.generation=a.generation
      JOIN jobs j ON j.id=a.job_id AND j.project_id=a.project_id AND j.generation=a.generation
      ${joinMeasurements}
      GROUP BY a.project_id,a.runner_id,a.adapter,j.input->'employee'->>'id'
      ORDER BY a.project_id,a.runner_id,a.adapter,employee`);
    for (const row of rows) {
      const { room, setup } = current.get(row.project)!;
      const provider = providerFor(setup, row) ?? null;
      const data = totals(row);
      add(room, data);
      if (!this.providers.has(provider)) this.providers.set(provider, { used: 0, repeats: 0 });
      if (!this.employees.has(row.employee)) this.employees.set(row.employee, { used: 0, repeats: 0 });
      add(this.providers.get(provider)!, data);
      add(this.employees.get(row.employee)!, data);
    }
  }

  result(): CompanyUsage {
    const overall = { used: 0, repeats: 0 };
    const rooms = this.rooms.sort((a, b) => b.used - a.used || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    for (const room of rooms) add(overall, room);
    const providers = [...this.providers].map(([provider, data]) => ({ provider, ...data }));
    const employees = [...this.employees].map(([employeeId, data]) => ({ employeeId, ...data }));
    const busiest = (a: UsageTotals, b: UsageTotals) => b.used - a.used;
    return { ...overall, rooms, providers: providers.sort(busiest), employees: employees.sort(busiest) };
  }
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
