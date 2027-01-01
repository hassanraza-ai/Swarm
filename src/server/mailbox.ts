import { accessHold, mailboxAvailable } from './github-access.js';
import { deferGitHub, GitHubRateLimit } from './github-rate.js';
import { canDispatch, dispatchState } from './control.js';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Plan } from '../shared/protocol.js';
import type { ThreadView } from '../shared/views.js';
import { transaction, type Database } from './db.js';
import { requireCondition } from './errors.js';
import type { Destination, Mailbox, Publication } from './github-issues.js';

export const mailboxSchema = `
  CREATE TABLE IF NOT EXISTS github_threads (
    id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id), generation integer NOT NULL,
    task_id text NOT NULL, repository text NOT NULL, repository_id text NOT NULL,
    title text NOT NULL, brief text NOT NULL, receipt text, issue integer,
    state text NOT NULL, started_at timestamptz, attempt uuid,
    UNIQUE (project_id,generation,task_id)
  );
`;

type Scope = { id: string; generation: number };
export async function queueThreads(db: Database, project: Scope, name: string, plan: Plan, dest: Destination) {
  requireCondition(!await accessHold(db, dest), 'GitHub sync is paused. Restore access before sharing a new run.');
  const add = (task: string, title: string, brief: string) => db.query(`
    INSERT INTO github_threads(id,project_id,generation,task_id,repository,repository_id,title,brief,state)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued')`,
  [randomUUID(), project.id, project.generation, task, dest.repository, String(dest.repositoryId), title.slice(0, 240), brief]);
  await add('$goal', 'Swarm · ' + name, 'Approved run ' + project.generation + ' · ' + plan.tasks.length + ' tasks');
  for (const task of plan.tasks) {
    await add(task.id, name + ' · ' + task.title, 'Role ' + task.role + '\n\n' +
      (task.dependsOn.length ? 'Depends on ' + task.dependsOn.join(', ') : 'No dependencies'));
  }
}

export async function recordReceipt(db: Database, project: Scope, task: string, body: string) {
  await db.query(`UPDATE github_threads SET receipt=$4,
    state=CASE WHEN state='posted' THEN 'queued' ELSE state END
    WHERE project_id=$1 AND generation=$2 AND task_id=$3`, [project.id, project.generation, task, body]);
}

// Local packages share the thread projection but never enable GitHub publication.
export async function queueReviewReceipt(db: Database, project: Scope, task: string, attempt: number, body: string) {
  const linked = await threads(db, project);
  if (!linked.length) return false;
  const changed = await db.query(`UPDATE github_threads SET receipt=$4,review_attempt=$5,
    state=CASE WHEN state='posted' THEN 'queued' ELSE state END
    WHERE project_id=$1 AND generation=$2 AND task_id=$3 AND receipt IS NULL`,
  [project.id, project.generation, task, body, attempt]);
  requireCondition(changed.rowCount, 'Missing or busy review handoff thread.');
  return true;
}

export async function threads(db: Database, project: Scope) {
  return (await db.query<ThreadView>(`SELECT id,task_id AS "taskId",repository,issue,state FROM github_threads
    WHERE project_id=$1 AND generation=$2 ORDER BY task_id`, [project.id, project.generation])).rows;
}

// Shared coordinator details only. The portable store has no publication workers.
export async function handoffStatus(db: Database, project: Scope) {
  return (await db.query<ThreadView>(`SELECT t.id,t.task_id AS "taskId",t.repository,t.issue,t.state,
    CASE WHEN t.state='uncertain' THEN t.attempt END AS "recoveryId",
    CASE WHEN t.issue IS NOT NULL THEN t.review_attempt END AS "reviewAttempt",
    l.retry_at AS "retryAt"
    FROM github_threads t LEFT JOIN github_limits l ON l.repository_id=t.repository_id AND l.retry_at>now()
    WHERE t.project_id=$1 AND t.generation=$2 ORDER BY t.task_id`, [project.id, project.generation])).rows;
}

export async function recoverThread(db: Database, destination: Destination, projectId: string, id: string,
  recoveryId: string, confirmedAbsent: boolean) {
  const changed = await db.query(`UPDATE github_threads SET state=$6,attempt=NULL
    WHERE repository_id=$1 AND repository=$2 AND id=$3 AND project_id=$4 AND state='uncertain'
    AND attempt=$5 AND ${mailboxAvailable} AND generation=(SELECT generation FROM projects WHERE id=$4)`,
  [String(destination.repositoryId), destination.repository, id, projectId, recoveryId, confirmedAbsent ? 'queued' : 'reconcile']);
  requireCondition(changed.rowCount, 'GitHub recovery is unavailable or has changed. Refresh the project and check the destination.');
}

interface Pending {
  id: string; task_id: string; project_id: string; generation: number;
  title: string; brief: string; receipt: string | null; issue: number | null;
  parent: number | null; state: string; review_attempt: number | null;
}

async function claimPublication(db: Database, destination: Destination) {
  const state = await dispatchState(db);
  if (state.paused && !state.keep) return;
  await db.query(`UPDATE github_threads SET state='reconcile', attempt=NULL
    WHERE state='working' AND started_at<$1`, [new Date(Date.now() - 5 * 60_000).toISOString()]);
  const { rows: [row] } = await db.query<Pending>(`
    SELECT t.*,root.issue AS parent FROM github_threads t
    JOIN projects p ON p.id=t.project_id AND p.generation=t.generation
    JOIN github_threads root ON root.project_id=t.project_id AND root.generation=t.generation AND root.task_id='$goal'
    WHERE p.phase IN ('executing','blocked') AND t.state IN ('queued','reconcile') AND ${canDispatch}
      AND (t.task_id='$goal' OR root.issue IS NOT NULL)
      AND t.repository_id=$1 AND t.repository=$2 AND ${mailboxAvailable}
    ORDER BY t.started_at NULLS FIRST,t.id LIMIT 1`, [String(destination.repositoryId), destination.repository]);
  if (!row) return;
  const attempt = randomUUID();
  await db.query("UPDATE github_threads SET state='working',attempt=$2,started_at=now() WHERE id=$1", [row.id, attempt]);
  const item: Publication = {
    title: row.title, issue: row.issue, marker: 'swarm-' + row.id, reconcile: row.state === 'reconcile',
    ...(row.issue && row.review_attempt ? { reviewAttempt: row.review_attempt } : {}),
    body: row.issue ? row.receipt! : row.brief + (row.parent ? '\n\nObjective #' + row.parent : ''),
  };
  return { row, item, attempt };
}

// No transaction or project lock is held while waiting for GitHub.
export async function flushPublication(pool: Pool, mailbox: Mailbox,
  resume: (db: Database, projectId: string, generation: number, review?: { task: string; attempt: number }) => Promise<void>) {
  const work = await transaction(pool, db => claimPublication(db, mailbox));
  if (!work) return false;
  const { row, item, attempt } = work;
  let issue: number | undefined;
  let limit: GitHubRateLimit | undefined;
  try {
    issue = await mailbox.publish(item, async () => {
      // The installation or the project can change during GitHub preflight.
      const valid = await pool.query(`SELECT 1 FROM github_threads t
        JOIN projects p ON p.id=t.project_id AND p.generation=t.generation
        WHERE t.repository_id=$1 AND t.id=$2 AND t.attempt=$3 AND t.state='working'
          AND p.phase IN ('executing','blocked') AND ${mailboxAvailable}
          AND ${canDispatch}`,
      [String(mailbox.repositoryId), row.id, attempt]);
      requireCondition(valid.rowCount, 'Publication is no longer authorized.');
    });
  }
  catch (error) {
    if (error instanceof GitHubRateLimit) limit = error;
  }
  await transaction(pool, async db => {
    if (!issue) {
      // A throttled preflight made no write. Once a POST went out, only
      // receipt reconciliation can resolve the outcome automatically.
      if (limit) await deferGitHub(db, mailbox.repositoryId, limit);
      const next = limit ? (limit.sentWrite ? 'reconcile' : row.state)
        : (item.reconcile ? 'uncertain' : 'reconcile');
      // Give every recovery prompt a new ID so an old phone action cannot
      // authorize a later resend on the same issue.
      await db.query("UPDATE github_threads SET state=$3,attempt=$4 WHERE id=$1 AND attempt=$2",
        [row.id, attempt, next, next === 'uncertain' ? randomUUID() : null]);
      return;
    }
    const changed = await db.query(`UPDATE github_threads SET issue=$3,attempt=NULL,
      state=CASE WHEN issue IS NULL AND receipt IS NOT NULL THEN 'queued'
        WHEN issue IS NOT NULL AND review_attempt IS NULL THEN 'confirmed' ELSE 'posted' END,
      receipt=CASE WHEN issue IS NOT NULL AND review_attempt IS NOT NULL THEN NULL ELSE receipt END,
      review_attempt=CASE WHEN issue IS NULL THEN review_attempt ELSE NULL END
      WHERE id=$1 AND attempt=$2`, [row.id, attempt, issue]);
    // Confirming a submission releases review only. Acceptance has a distinct
    // final receipt which releases dependent work and integrated delivery.
    if (changed.rowCount && item.issue) await resume(db, row.project_id, row.generation,
      item.reviewAttempt ? { task: row.task_id, attempt: item.reviewAttempt } : undefined);
  });
  return true;
}
