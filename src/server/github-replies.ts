import { holdAccess, mailboxAvailable } from './github-access.js';
import { deferGitHub, GitHubRateLimit } from './github-rate.js';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from './db.js';
import type { Destination } from './github-issues.js';
import { requireCondition } from './errors.js';
import { savePost } from './town-hall.js';

export const replySchema = `
  CREATE TABLE IF NOT EXISTS github_limits (
    repository_id text PRIMARY KEY, retry_at timestamptz NOT NULL, delay_minutes integer NOT NULL
  );
  ALTER TABLE github_threads ADD COLUMN IF NOT EXISTS scan_at timestamptz NOT NULL DEFAULT now();
  ALTER TABLE github_threads ADD COLUMN IF NOT EXISTS scan_page integer NOT NULL DEFAULT 1;
  ALTER TABLE github_threads ADD COLUMN IF NOT EXISTS scan_attempt uuid;
  CREATE INDEX IF NOT EXISTS github_scan_due ON github_threads(repository_id,scan_at) WHERE issue IS NOT NULL;
  CREATE TABLE IF NOT EXISTS github_replies (
    delivery text PRIMARY KEY, thread_id uuid NOT NULL REFERENCES github_threads(id),
    comment_id text NOT NULL, author_id text NOT NULL, issue integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
    retry_at timestamptz NOT NULL DEFAULT now(), state text NOT NULL DEFAULT 'pending',
    UNIQUE(thread_id,comment_id)
  );
  CREATE INDEX IF NOT EXISTS github_replies_due ON github_replies(state,retry_at);
`;

export type Webhook = Destination & { secret: string; installationId: number };
const number = z.number().int().positive();
const payload = z.object({
  action: z.literal('created'),
  repository: z.object({ id: number, private: z.literal(true), full_name: z.string() }),
  installation: z.object({ id: number }),
  issue: z.object({ number, pull_request: z.never().optional(), body: z.string().nullable() }),
  comment: z.object({ id: number, user: z.object({ type: z.literal('User'), id: number }) }),
});

export function mountReplies(router: Router, pool: Pool, config: Webhook) {
  router.post('/github/webhook', express.raw({ type: 'application/json', inflate: false, limit: '1mb' }),
    async (req, res) => {
      const signature = req.header('X-Hub-Signature-256') ?? '';
      requireCondition(Buffer.isBuffer(req.body) && /^sha256=[0-9a-f]{64}$/.test(signature), 'Missing signature', 401);
      const expected = createHmac('sha256', config.secret).update(req.body).digest();
      requireCondition(timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex')), 'Invalid signature', 401);
      const event = req.header('X-GitHub-Event') ?? '';
      if (!['issue_comment', 'installation', 'installation_repositories'].includes(event)) return res.sendStatus(204);
      const delivery = z.uuid().parse(req.header('X-GitHub-Delivery'));
      let input: unknown;
      try { input = JSON.parse(req.body.toString('utf8')); }
      catch { return res.sendStatus(400); }
      if (event !== 'issue_comment') {
        const applied = await holdAccess(pool, config, event, input, delivery);
        return res.sendStatus(applied ? 202 : 204);
      }
      const parsed = payload.safeParse(input);
      if (!parsed.success) return res.sendStatus(204);
      const { repository, installation, issue, comment } = parsed.data;
      if (repository.id !== config.repositoryId || installation.id !== config.installationId ||
          repository.full_name.toLowerCase() !== config.repository.toLowerCase()) return res.sendStatus(204);
      const marker = /<!-- swarm-([a-f0-9-]+):issue -->$/.exec(issue.body ?? '');
      const thread = z.uuid().safeParse(marker?.[1]);
      if (!thread.success) return res.sendStatus(204);
      // Persist IDs only. The processor obtains current content from GitHub after
      // matching the actual issue number, so a copied marker cannot route a comment.
      await pool.query(`INSERT INTO github_replies(delivery,thread_id,comment_id,author_id,issue)
        SELECT $1,t.id,$2,$3,$4 FROM github_threads t
        JOIN projects p ON p.id=t.project_id AND p.generation=t.generation
        WHERE t.id=$5 AND t.repository_id=$6 AND (t.issue IS NULL OR t.issue=$4)
        ON CONFLICT DO NOTHING`,
      [delivery, String(comment.id), String(comment.user.id), issue.number, thread.data, String(repository.id)]);
      res.sendStatus(202);
    });
}

export type ReplyReader = Destination & {
  readReply: (issue: number, marker: string, commentId: string, authorId: string) => Promise<{ login: string; text: string } | null>;
};

interface Receipt {
  thread_id: string;
  delivery: string;
  comment_id: string;
  author_id: string;
  issue: number;
  attempts: number;
  project_id: string;
  generation: number;
}

export async function ingestReply(pool: Pool, source: ReplyReader) {
  // Reserve a short lease without blocking other coordinator processes during IO.
  const { rows: [row] } = await transaction(pool, db => db.query<Receipt>(`
    WITH candidate AS (
      SELECT r.delivery,t.project_id,t.generation FROM github_replies r
      JOIN github_threads t ON t.id=r.thread_id AND t.issue=r.issue
      JOIN projects p ON p.id=t.project_id AND p.generation=t.generation
      WHERE t.repository_id=$1 AND t.repository=$2 AND ${mailboxAvailable} AND r.state='pending' AND r.retry_at<=now()
      ORDER BY r.created_at,r.delivery LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE github_replies r SET attempts=attempts+1,retry_at=now()+interval '1 minute'
    FROM candidate c WHERE r.delivery=c.delivery
    RETURNING r.*,c.project_id,c.generation`, [String(source.repositoryId), source.repository]));
  if (!row) return false;
  let comment;
  try { comment = await source.readReply(row.issue, 'swarm-' + row.thread_id, row.comment_id, row.author_id); }
  catch (error) {
    if (error instanceof GitHubRateLimit) await deferGitHub(pool, source.repositoryId, error);
    const delay = Math.min(3600, 15 * 2 ** Math.min(row.attempts, 8));
    await pool.query('UPDATE github_replies SET retry_at=$3 WHERE delivery=$1 AND attempts=$2 AND state=\'pending\'',
      [row.delivery, row.attempts, new Date(Date.now() + delay * 1000)]);
    return true;
  }
  await transaction(pool, async db => {
    const updated = await db.query(`UPDATE github_replies SET state=$3
      WHERE delivery=$1 AND attempts=$2 AND state='pending'`, [row.delivery, row.attempts, comment ? 'read' : 'ignored']);
    if (!updated.rowCount || !comment) return;
    const active = await db.query('SELECT id FROM projects WHERE id=$1 AND generation=$2', [row.project_id, row.generation]);
    if (!active.rowCount) return;
    const link = 'https://github.com/' + source.repository + '/issues/' + row.issue + '#issuecomment-' + row.comment_id;
    const body = comment.text.length > 3700 ? comment.text.slice(0, 3700) + '…' : comment.text;
    await savePost(db, row.project_id, row.generation, {
      kind: 'github', author: '@' + comment.login, role: 'GitHub discussion', jobId: null,
    }, { text: body + '\n\n[Source on GitHub](' + link + ')' }, randomUUID());
    await db.query('INSERT INTO events(project_id,generation,message) VALUES($1,$2,$3)',
      [row.project_id, row.generation, 'Imported a discussion reply from GitHub issue #' + row.issue]);
    await db.query('UPDATE projects SET updated_at=now() WHERE id=$1', [row.project_id]);
  });
  return true;
}

export type ReplyScanner = Destination & {
  listReplies(issue: number, marker: string, page: number): Promise<{
    comments: { commentId: string; authorId: string }[];
    more: boolean;
  }>;
};

// Scan one page per tick. A coordinator crash releases the scan after five
// minutes. The same uniqueness constraint covers webhooks and recovered rows.
export async function scanReplies(pool: Pool, source: ReplyScanner) {
  const attempt = randomUUID();
  const { rows: [thread] } = await transaction(pool, db => db.query<{ id: string; issue: number; scan_page: number }>(`
    WITH due AS (
      SELECT t.id FROM github_threads t JOIN projects p ON p.id=t.project_id AND p.generation=t.generation
      WHERE t.repository_id=$1 AND t.repository=$2 AND ${mailboxAvailable} AND t.issue IS NOT NULL AND t.scan_at<=now()
        AND p.phase IN ('executing','verifying','blocked')
      ORDER BY t.scan_at,t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED
    )
    UPDATE github_threads t SET scan_at=now()+interval '5 minutes',scan_attempt=$3
    FROM due WHERE t.id=due.id RETURNING t.id,t.issue,t.scan_page`,
  [String(source.repositoryId), source.repository, attempt]));
  if (!thread) return false;
  let page;
  try { page = await source.listReplies(thread.issue, 'swarm-' + thread.id, thread.scan_page); }
  catch (error) {
    if (!(error instanceof GitHubRateLimit)) throw error;
    await deferGitHub(pool, source.repositoryId, error);
    await pool.query('UPDATE github_threads SET scan_at=now(),scan_attempt=NULL WHERE id=$1 AND scan_attempt=$2',
      [thread.id, attempt]);
    return true;
  }
  await transaction(pool, async db => {
    const changed = await db.query(`UPDATE github_threads SET scan_attempt=NULL,
      scan_page=CASE WHEN $3 THEN scan_page+1 ELSE 1 END,
      scan_at=CASE WHEN $3 THEN now() ELSE now()+interval '5 minutes' END
      WHERE id=$1 AND scan_attempt=$2`, [thread.id, attempt, page.more]);
    if (!changed.rowCount || !page.comments.length) return;
    await db.query(`INSERT INTO github_replies(delivery,thread_id,comment_id,author_id,issue)
      SELECT 'scan:' || $1::text || ':' || c.comment_id, $1::uuid, c.comment_id,c.author_id,$2
      FROM unnest($3::text[], $4::text[]) AS c(comment_id, author_id)
      ON CONFLICT DO NOTHING`, [thread.id, thread.issue,
      page.comments.map(row => row.commentId), page.comments.map(row => row.authorId)]);
  });
  return true;
}
