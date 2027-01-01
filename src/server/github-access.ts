import { z } from 'zod';
import type { Pool } from 'pg';
import { transaction, type Database } from './db.js';
import { HttpError, requireCondition } from './errors.js';
import type { Destination } from './github-issues.js';
import { deferGitHub, GitHubRateLimit, rateAvailable } from './github-rate.js';

export const accessSchema = `
  CREATE TABLE IF NOT EXISTS github_access_events (
    version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    delivery uuid UNIQUE NOT NULL, repository_id text NOT NULL, installation_id text NOT NULL,
    reason text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), restored_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS github_access_pending ON github_access_events(repository_id,version)
    WHERE restored_at IS NULL;
`;

// All three worker queries bind the stable repository ID as $1.
export const mailboxAvailable = `${rateAvailable} AND NOT EXISTS (
  SELECT 1 FROM github_access_events WHERE repository_id=$1 AND restored_at IS NULL
)`;

const installation = z.object({ action: z.string(), installation: z.object({ id: z.number().int().positive() }) });
const removal = z.object({ repository_selection: z.string().optional(), repositories_removed: z.array(z.object({ id: z.number().int().positive() })) });

export async function holdAccess(pool: Pool, config: Destination & { installationId: number },
  event: string, input: unknown, delivery: string) {
  const parsed = installation.safeParse(input);
  if (!parsed.success || parsed.data.installation.id !== config.installationId) return false;
  const { action } = parsed.data;
  let reason = action;
  if (event === 'installation_repositories') {
    const list = removal.safeParse(input);
    if (action !== 'removed' || !list.success) return false;
    // GitHub may omit individual removals when changing from all to selected repositories.
    if (!list.data.repositories_removed.length && list.data.repository_selection === 'selected') reason = 'selection';
    else if (!list.data.repositories_removed.some(repo => repo.id === config.repositoryId)) return false;
  } else if (event !== 'installation' || !['suspend', 'deleted'].includes(action)) return false;

  const repo = String(config.repositoryId);
  await transaction(pool, async db => {
    const inserted = await db.query(`INSERT INTO github_access_events(delivery,repository_id,installation_id,reason)
      VALUES ($1,$2,$3,$4) ON CONFLICT(delivery) DO NOTHING`, [delivery, repo, String(config.installationId), reason]);
    if (!inserted.rowCount) return;
    // Invalidate in-flight completions. A write may already have reached GitHub.
    // Only receipt lookup may resume it, never an automatic second POST.
    await db.query(`UPDATE github_threads SET
      state=CASE WHEN state='working' THEN 'reconcile' ELSE state END,
      attempt=CASE WHEN state='uncertain' THEN gen_random_uuid() ELSE NULL END,
      scan_attempt=NULL,scan_at=now()
      WHERE repository_id=$1 AND (state IN ('working','uncertain') OR scan_attempt IS NOT NULL)`, [repo]);
    await db.query(`UPDATE github_replies r SET attempts=attempts+1,retry_at=now()
      FROM github_threads t WHERE r.thread_id=t.id AND t.repository_id=$1 AND r.state='pending'`, [repo]);
  });
  return true;
}

export async function accessHold(db: Database, destination: Destination) {
  const { rows: [hold] } = await db.query<{ version: string; reason: string; available: boolean }>(
    `SELECT version::text AS version,reason,${rateAvailable} AS available
     FROM github_access_events e WHERE repository_id=$1 AND restored_at IS NULL ORDER BY e.version DESC LIMIT 1`,
    [String(destination.repositoryId)]);
  return hold;
}

export async function restoreAccess(pool: Pool, destination: Destination, version: string,
  verify: () => Promise<void>) {
  async function check(db: Database) {
    const hold = await accessHold(db, destination);
    requireCondition(hold?.version === version && hold.available, 'GitHub access changed or is rate limited. Refresh and try again.');
  }
  await check(pool);
  // No database lock while requesting fresh private repository access.
  try { await verify(); }
  catch (error) {
    if (error instanceof GitHubRateLimit) await deferGitHub(pool, destination.repositoryId, error);
    throw new HttpError(503, 'Cannot verify private GitHub access. Check the installation and repository settings.');
  }
  await transaction(pool, async db => {
    await check(db);
    await db.query('UPDATE github_access_events SET restored_at=now() WHERE repository_id=$1 AND restored_at IS NULL',
      [String(destination.repositoryId)]);
  });
}
