import type { Agent } from '../shared/protocol.js';
import type { Database } from './db.js';

// A reviewer normally uses the exact computer and adapter pinned at approval.
// An explicit exception belongs to one review job and its submitted commit.
export const transferSchema = `
  CREATE TABLE IF NOT EXISTS job_transfers (
    job_id uuid NOT NULL REFERENCES jobs(id), version integer NOT NULL,
    revision_id uuid NOT NULL REFERENCES revisions(id), attempt integer NOT NULL,
    from_runner uuid NOT NULL, from_adapter text NOT NULL,
    to_runner uuid NOT NULL, to_adapter text NOT NULL,
    employee_id uuid, submission_sha text, transferred_at timestamptz NOT NULL,
    PRIMARY KEY(job_id,version)
  );`;

type Transfer = Agent & { version: number; revisionId: string; employeeId: string | null; sha: string | null };

export async function lastTransfer(db: Database, jobId: string) {
  const { rows } = await db.query<Transfer>(`
    SELECT version,revision_id AS "revisionId",to_runner AS "runnerId",to_adapter AS adapter,
      employee_id AS "employeeId",submission_sha AS sha
    FROM job_transfers WHERE job_id=$1 ORDER BY version DESC LIMIT 1`, [jobId]);
  return rows[0] as Transfer | undefined;
}
