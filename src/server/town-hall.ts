import { discussionPageSize, type DiscussionPage } from '../shared/discussion-history.js';
import { randomUUID } from 'node:crypto';
import { completionSchemas, type JobInput, type Mode, type OwnerMessage, type TownHallMessage, type TownHallPost } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export const townHallSchema = `
  CREATE TABLE IF NOT EXISTS town_hall_posts (
    id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id),
    generation integer NOT NULL, kind text NOT NULL, author text NOT NULL, role text NOT NULL,
    body text NOT NULL, reply_to uuid REFERENCES town_hall_posts(id), job_id uuid,
    created_at timestamptz NOT NULL DEFAULT (now())
  );
  CREATE INDEX IF NOT EXISTS town_hall_project_idx ON town_hall_posts(project_id, created_at DESC, id DESC);
`;

type Actor = Pick<TownHallPost, 'kind' | 'author' | 'role' | 'jobId'>;
interface Assignment {
  id: string;
  project_id: string;
  generation: number;
  mode: Mode;
  label: string;
  adapter: string | null;
  task_id: string | null;
  input: JobInput;
}
interface StoredPost {
  meeting_id?: string;
  id: string; generation: number; kind: Actor['kind']; author: string; role: string;
  body: string; reply_to: string | null; job_id: string | null; created_at: Date;
}
export const ownerActor: Actor = { kind: 'owner', author: 'Owner', role: 'Project owner', jobId: null };

export function assignmentActor(job: Assignment): Actor {
  const plan = job.input.plan;
  const task = plan?.tasks.find(item => item.id === job.task_id);
  const implementation = job.mode === 'review' ? undefined : plan?.roles.find(role => role.id === task?.role);
  const role = implementation?.title ?? {
    delegate: 'Project lead', draft: 'Project lead', revise: 'Project lead', critique: 'Reviewer', review: 'Task reviewer',
    deliver: 'Publisher', inspect: 'Repository scout', investigate: job.label, implement: 'Implementer',
  }[job.mode];
  return { kind: 'agent', author: job.input.employee?.name ?? (job.adapter === 'codex' ? 'Codex' : job.adapter ?? 'Swarm runner'), role, jobId: job.id };
}

function viewPost(row: StoredPost): TownHallPost {
  return {
    ...(row.meeting_id ? { meetingId: row.meeting_id } : {}),
    id: row.id, generation: row.generation, kind: row.kind, author: row.author, role: row.role,
    text: row.body, replyTo: row.reply_to, jobId: row.job_id, createdAt: row.created_at.toISOString(),
  };
}

const discussion = `SELECT p.*,m.meeting_id FROM town_hall_posts p
  LEFT JOIN meeting_posts m ON m.post_id=p.id WHERE p.project_id=$1`;

export async function posts(db: Database, projectId: string, limit?: 24 | 150): Promise<TownHallPost[]> {
  const { rows } = await db.query<StoredPost>(
    discussion + ' ORDER BY created_at DESC,id DESC' + (limit ? ' LIMIT ' + limit : ''),
    [projectId]);
  return rows.reverse().map(viewPost);
}

// Every page includes its first ID. Resolve both fields of the ordering
// key in SQL to preserve timestamp precision and reject foreign cursors.
export async function discussionPage(db: Database, project: string, through: string): Promise<DiscussionPage> {
  const { rows } = await db.query<StoredPost>(`
    ${discussion}
      AND (p.created_at, p.id) <= (
        SELECT created_at, id FROM town_hall_posts WHERE project_id=$1 AND id=$2
      )
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${discussionPageSize + 1}`, [project, through]);
  requireCondition(rows.length, 'This discussion position is unavailable. Reopen the history.', 422);
  return { posts: rows.slice(0, discussionPageSize).map(viewPost), older: rows[discussionPageSize]?.id ?? null };
}

export async function postsAfter(db: Database, projectId: string, after?: string): Promise<TownHallPost[]> {
  if (!after) return posts(db, projectId, 24);
  // Keep the cursor at database precision. A JS Date loses PostgreSQL
  // microseconds and can make an agent read the same page indefinitely.
  // Include the anchor to distinguish an empty result from a foreign cursor.
  const { rows } = await db.query<StoredPost>(`
    ${discussion}
      AND (p.created_at, p.id) >= (
        SELECT created_at, id FROM town_hall_posts WHERE project_id=$1 AND id=$2
      )
    ORDER BY p.created_at, p.id LIMIT 25
  `, [projectId, after]);
  requireCondition(rows.length, 'Town Hall cursor is outside this project', 422);
  return rows.slice(1).map(viewPost);
}

// Called inside the same serialized write transaction as savePost. A confirmed
// send can be acknowledged after the project moves on, but never replayed into a new run.
export async function previousOwnerPost(db: Database, project: string, generation: number, message: OwnerMessage) {
  const { receipt } = message;
  if (!receipt) return;
  const conflict = 'This send ID belongs to a different post.';
  requireCondition(receipt.projectId === project, conflict);
  const { rows: [post] } = await db.query<StoredPost & { project_id: string }>(`
    SELECT p.*,m.meeting_id FROM town_hall_posts p
    LEFT JOIN meeting_posts m ON m.post_id=p.id WHERE p.id=$1`, [receipt.id]);
  if (post) {
    requireCondition(post.project_id === project && post.generation === receipt.generation &&
      post.kind === 'owner' && !post.meeting_id && post.body === message.text &&
      post.reply_to === (message.replyTo ?? null), conflict);
    return receipt.id;
  }
  requireCondition(receipt.generation === generation, 'The run changed. Review and edit the draft before sending.');
  // Job IDs are reserved for the eventual publication of assignment results.
  requireCondition(!(await db.query('SELECT id FROM jobs WHERE id=$1', [receipt.id])).rowCount, conflict);
}

export async function savePost(db: Database, projectId: string, generation: number, actor: Actor,
  message: TownHallMessage, id: string = randomUUID(), createdAt?: Date) {
  if (message.replyTo) {
    const parent = await db.query('SELECT id FROM town_hall_posts WHERE project_id=$1 AND id=$2', [projectId, message.replyTo]);
    requireCondition(parent.rowCount, 'The message you’re replying to is outside this project', 422);
  }
  if (!createdAt) {
    // A newly committed post must sort after any cursor a reader already received.
    const latest = await db.query<{ created_at: Date }>(
      'SELECT created_at FROM town_hall_posts WHERE project_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1', [projectId]);
    createdAt = new Date(Math.max(Date.now(), (latest.rows[0]?.created_at.getTime() ?? 0) + 1));
  }
  await db.query(`
    INSERT INTO town_hall_posts (id,project_id,generation,kind,author,role,body,reply_to,job_id,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING
  `, [id, projectId, generation, actor.kind, actor.author, actor.role,
    message.text, message.replyTo ?? null, actor.jobId, createdAt.toISOString()]);
  return id;
}

const publishedModes = ['investigate', 'critique', 'implement', 'revise', 'review'] as const;
export async function publishResult(db: Database, job: Assignment, result: unknown, completedAt?: Date) {
  let text: string | undefined;
  if (job.mode === 'investigate' || job.mode === 'critique') {
    const report = completionSchemas[job.mode].safeParse(result);
    if (report.success) text = [report.data.summary, ...report.data.findings.slice(0, 4).map(finding => '• ' + finding)].join('\n');
  } else if (job.mode === 'review') {
    const report = completionSchemas.review.safeParse(result);
    if (report.success) text = job.label + ' · ' + report.data.sha.slice(0, 12) + '\n' +
      report.data.criteria.map((item, i) => (i + 1) + (item.passed ? ' passed · ' : ' failed · ') + item.evidence).join('\n');
  } else if (job.mode === 'implement') {
    const report = completionSchemas.implement.safeParse(result);
    if (report.success) text = job.label + ' · ' + report.data.sha.slice(0, 12) + '\n' + report.data.summary +
      (report.data.checks.length ? '\nChecks reported: ' + report.data.checks.join(', ') : '');
  } else if (job.mode === 'revise') {
    const report = completionSchemas.revise.safeParse(result);
    if (report.success) text = report.data.plan?.summary;
  }
  if (!text) return;
  await savePost(db, job.project_id, job.generation, assignmentActor(job), { text: text.slice(0, 4_000) },
    job.input.repair && !completedAt ? randomUUID() : job.id, completedAt);
}

export async function backfillDiscussion(db: Database) {
  const { rows } = await db.query<Assignment & { result: unknown; completed_at: Date }>(`
    SELECT j.*,COALESCE((
      SELECT MAX(e.created_at) FROM events e WHERE e.project_id=j.project_id AND e.generation=j.generation
        AND e.message='Completed ' || j.label
    ), j.created_at) AS completed_at FROM jobs j
    WHERE j.status='done' AND j.mode IN (${publishedModes.map(mode => "'" + mode + "'").join(',')})
      AND NOT EXISTS (SELECT 1 FROM town_hall_posts p WHERE p.id=j.id)
    ORDER BY completed_at,j.id
  `);
  for (const row of rows) await publishResult(db, row, row.result, row.completed_at);
}
