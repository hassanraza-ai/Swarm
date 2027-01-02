import { wikiGrantSchema } from './wiki-grants.js';
import { routineSchema } from './routines.js';
import { deliverableSchema } from './deliverables.js';
import { runnerControlSchema } from './runner-control.js';
import { historySchema, withCheckpoints } from './history.js';
import { departmentSchema } from './departments.js';
import { templateSchema } from './teams.js';
import { accessSchema } from './github-access.js';
import { phoneSchema } from './phones.js';
import { replySchema } from './github-replies.js';
import { controlSchema } from './control.js';
import { transferSchema } from './transfers.js';
import { knowledgeSchema, runbookSchema } from './knowledge.js';
import { budgetSchema } from './budgets.js';
import { mailboxSchema } from './mailbox.js';
import { pairingSchema } from './pairing.js';
import { loginSchema } from './github-login.js';
import { directorySchema, staffingSchema } from './employees.js';
import pg, { type QueryResultRow } from 'pg';
import { meetingSchema } from './meetings.js';
import { backfillDiscussion, townHallSchema } from './town-hall.js';

export interface Database {
  onActivity?: (project: string, generation: number, eventId: string) => void;
  query<Row extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]):
    Promise<{ rows: Row[]; rowCount: number | null }>;
}


export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });

export async function transaction<T>(db: pg.Pool, work: (client: Database) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Keep workflow transitions and job claims atomic across all server processes.
    await client.query('SELECT pg_advisory_xact_lock(731539126)');
    const result = await withCheckpoints(client, work);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(db: pg.Pool) {
  await transaction(db, async client => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL
      );
      CREATE TABLE IF NOT EXISTS enrollment_codes (
        code_hash text PRIMARY KEY, expires_at timestamptz NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runners (
        id uuid PRIMARY KEY, token_hash text UNIQUE NOT NULL, registration jsonb NOT NULL,
        last_seen timestamptz NOT NULL DEFAULT now(), revoked boolean NOT NULL DEFAULT false
      );
      CREATE TABLE IF NOT EXISTS projects (
        id uuid PRIMARY KEY, setup jsonb NOT NULL, phase text NOT NULL,
        generation integer NOT NULL DEFAULT 1, base text, question jsonb,
        question_job uuid, feedback text, delivery jsonb,
        decisions jsonb NOT NULL DEFAULT '[]'::jsonb, updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id), generation integer NOT NULL,
        mode text NOT NULL, label text NOT NULL, runner_id uuid NOT NULL REFERENCES runners(id),
        adapter text, task_id text, input jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'queued', attempt integer NOT NULL DEFAULT 0,
        lease_hash text, lease_until timestamptz, error text, result jsonb,
        losses integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS revisions (
        id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id), generation integer NOT NULL,
        number integer NOT NULL, plan jsonb NOT NULL, approved boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id, number)
      );
      CREATE TABLE IF NOT EXISTS events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id), generation integer NOT NULL,
        message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS jobs_project_idx ON jobs(project_id, generation, mode);
      CREATE INDEX IF NOT EXISTS jobs_runner_idx ON jobs(runner_id, status, created_at);
      CREATE INDEX IF NOT EXISTS events_project_idx ON events(project_id, id DESC);
    `);
    await client.query(historySchema);
    await client.query(controlSchema);
    await client.query(runnerControlSchema);
    await client.query(budgetSchema);
    await client.query(knowledgeSchema);
    await client.query(deliverableSchema);
    await client.query(routineSchema);
    await client.query(wikiGrantSchema + runbookSchema);
    await client.query('ALTER TABLE wiki_grants ADD COLUMN IF NOT EXISTS runbook text');
    await client.query(transferSchema);
    await client.query(directorySchema + templateSchema + departmentSchema);
    await client.query(loginSchema);
    await client.query(phoneSchema);
    await client.query(pairingSchema);
    await client.query(mailboxSchema);
    await client.query('ALTER TABLE github_threads ADD COLUMN IF NOT EXISTS review_attempt integer');
    await client.query("UPDATE github_threads SET attempt=gen_random_uuid() WHERE state='uncertain' AND attempt IS NULL");
    await client.query(replySchema);
    await client.query(accessSchema);
    await client.query(staffingSchema);
    await client.query(townHallSchema + meetingSchema);
    await backfillDiscussion(client);
  });
}
