import type { Database } from './db.js';
import type { ProjectSetup } from '../shared/protocol.js';
import { requireCondition } from './errors.js';

// A spent slot is never refunded. A lost response can mean an adapter is already running.
export const budgetSchema = `
  CREATE TABLE IF NOT EXISTS agent_attempts (
    project_id uuid NOT NULL REFERENCES projects(id), generation integer NOT NULL,
    job_id uuid NOT NULL REFERENCES jobs(id), attempt integer NOT NULL,
    runner_id uuid NOT NULL, adapter text NOT NULL, mode text NOT NULL,
    started_at timestamptz NOT NULL, deadline timestamptz NOT NULL,
    PRIMARY KEY(job_id,attempt)
  );
  CREATE TABLE IF NOT EXISTS attempt_measurements (
    job_id uuid NOT NULL, attempt integer NOT NULL,
    tokens bigint, model_requests integer, estimate_usd double precision,
    PRIMARY KEY(job_id,attempt),
    FOREIGN KEY(job_id,attempt) REFERENCES agent_attempts(job_id,attempt)
  );
  CREATE INDEX IF NOT EXISTS agent_attempts_run ON agent_attempts(project_id,generation);
`;

type Project = { id: string; generation: number; setup: ProjectSetup };
type Job = { id: string; attempt: number; runner_id: string; adapter: string | null; mode: string };

const consumed = '(SELECT count(*) FROM agent_attempts a WHERE a.project_id=p.id AND a.generation=p.generation)';
export const hasAttempts = `(p.setup->'limits'->>'attempts' IS NULL
  OR ${consumed} < CAST(p.setup->'limits'->>'attempts' AS INTEGER))`;
export const withinBudget = `(j.adapter IS NULL OR ${hasAttempts})`;
export const projectWithUsage = `SELECT p.*, ${consumed} AS used,
  (SELECT count(*) FROM jobs j WHERE j.project_id=p.id AND j.generation=p.generation
    AND j.adapter IS NOT NULL AND j.status='queued') AS waiting
  FROM projects p`;

export function usage(project: Project & { used: number | string; waiting: number | string }) {
  const { limits } = project.setup;
  if (!limits) return;
  const used = Number(project.used);
  return { ...limits, used, held: used >= limits.attempts ? Number(project.waiting) : 0 };
}

// The coordinator serializes selection and reservation in the same transaction.
export async function reserve(db: Database, p: Project, j: Job, start: number) {
  const { limits } = p.setup;
  if (!j.adapter || !limits) return;
  const deadline = start + limits.minutes * 60_000;
  await db.query(`INSERT INTO agent_attempts(project_id,generation,job_id,attempt,runner_id,adapter,mode,started_at,deadline)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [p.id, p.generation, j.id, j.attempt + 1, j.runner_id,
    j.adapter, j.mode, new Date(start).toISOString(), new Date(deadline).toISOString()]);
  return deadline;
}

export async function deadlineFor(db: Database, p: Project, j: Job) {
  if (!j.adapter || !p.setup.limits) return;
  const { rows } = await db.query<{ deadline: Date }>(
    'SELECT deadline FROM agent_attempts WHERE job_id=$1 AND attempt=$2', [j.id, j.attempt]);
  requireCondition(rows[0], 'This attempt has no budget reservation');
  return rows[0].deadline.getTime();
}
