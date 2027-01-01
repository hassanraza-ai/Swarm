import { createHash } from 'node:crypto';
import { z } from 'zod';
import { id } from '../shared/protocol.js';
import { pageSize, type Deliverable, type DeliverablePage } from '../shared/deliverables.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import { appendEvent } from './history.js';

export const deliverableSchema = `
  CREATE TABLE IF NOT EXISTS deliverable_revisions (
    project_id uuid NOT NULL REFERENCES projects(id), id uuid NOT NULL, revision integer NOT NULL,
    generation integer NOT NULL, title text NOT NULL, format text NOT NULL,
    content text NOT NULL, criteria text NOT NULL, digest text NOT NULL,
    author text NOT NULL, created_at timestamptz NOT NULL, source_id uuid,
    accepted_by text, evidence text, accepted_at timestamptz,
    PRIMARY KEY(project_id,id,revision)
  );
  CREATE INDEX IF NOT EXISTS deliverables_recent ON deliverable_revisions(project_id,created_at DESC,id,revision DESC);
`;

const text = (limit: number) => z.string().max(limit).refine(value => !!value.trim() && !/[\0\p{Surrogate}]/u.test(value));
const number = z.number().int().positive().max(2147483647);
const target = { id, generation: number };
export const deliverableChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), ...target, previous: number.nullable(),
    title: text(140), format: z.enum(['report', 'design', 'dataset']), criteria: text(2000),
    content: text(16000), source: id.optional() }),
  z.strictObject({ action: z.literal('accept'), ...target, revision: number, evidence: text(4000) }),
]);
export const deliverableQuery = z.strictObject({ offset: z.coerce.number().int().min(0).max(1_000_000).default(0) });

async function generationFor(db: Database, project: string) {
  const { rows: [room] } = await db.query<{ generation: number }>('SELECT generation FROM projects WHERE id=$1', [project]);
  requireCondition(room, 'Project not found', 404);
  return room.generation;
}

export async function changeDeliverable(db: Database, project: string, actor: string, change: z.infer<typeof deliverableChange>) {
  const generation = await generationFor(db, project);
  requireCondition(generation === change.generation, 'The project run changed. Refresh before continuing.');
  const { rows: [head] } = await db.query<{ revision: number; generation: number }>(
    'SELECT revision,generation FROM deliverable_revisions WHERE project_id=$1 AND id=$2 ORDER BY revision DESC LIMIT 1',
    [project, change.id]);
  const stale = 'This revision is unavailable or changed. Refresh and review the latest version.';
  const now = new Date().toISOString();
  if (change.action === 'accept') {
    requireCondition(head?.revision === change.revision && head.generation === generation, stale);
    const result = await db.query(`UPDATE deliverable_revisions SET accepted_by=$5,evidence=$6,accepted_at=$7
      WHERE project_id=$1 AND id=$2 AND revision=$3 AND generation=$4 AND accepted_at IS NULL`,
    [project, change.id, change.revision, generation, actor, change.evidence, now]);
    requireCondition(result.rowCount, stale);
    await appendEvent(db, project, generation, 'Owner accepted deliverable ' + change.id + ' revision ' + change.revision);
    return { id: change.id, revision: change.revision };
  }
  requireCondition((head?.revision ?? null) === change.previous, stale);
  if (change.format === 'dataset') {
    let rows: unknown;
    try { rows = JSON.parse(change.content); } catch { /* report the expected shape below */ }
    requireCondition(Array.isArray(rows) && rows.length && rows.every(row =>
      row && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length),
    'Use a JSON array of nonempty records for a dataset.', 422);
  }
  if (change.source) {
    const { rows: [post] } = await db.query<{ body: string }>(
      'SELECT body FROM town_hall_posts WHERE id=$1 AND project_id=$2 AND generation=$3 AND kind=\'agent\'',
      [change.source, project, generation]);
    requireCondition(post?.body === change.content, 'The agent message must match this run and the entire text.', 422);
  }
  const revision = (change.previous ?? 0) + 1;
  const digest = createHash('sha256').update(change.content).digest('hex');
  await db.query(`INSERT INTO deliverable_revisions(project_id,id,revision,generation,title,format,content,criteria,
    digest,author,created_at,source_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [project, change.id, revision, generation, change.title, change.format, change.content, change.criteria,
    digest, actor, now, change.source ?? null]);
  await appendEvent(db, project, generation, 'Owner saved deliverable ' + change.id + ' revision ' + revision);
  return { id: change.id, revision };
}

type Row = Pick<Deliverable, 'id' | 'title' | 'revision' | 'generation' | 'format' | 'content' |
  'digest' | 'author' | 'criteria' | 'latest'> & {
  created_at: Date; accepted_at: Date | string | null; accepted_by: string; evidence: string;
  source_id: string | null; speaker: string; role: string;
};

export async function readDeliverables(db: Database, project: string, offset: number): Promise<DeliverablePage> {
  const generation = await generationFor(db, project);
  const { rows } = await db.query<Row>(`SELECT d.*,p.author AS speaker,p.role,
    (SELECT max(r.revision) FROM deliverable_revisions r WHERE r.project_id=d.project_id AND r.id=d.id) AS latest
    FROM deliverable_revisions d LEFT JOIN town_hall_posts p ON p.project_id=d.project_id AND p.generation=d.generation
      AND p.id=d.source_id AND p.kind='agent' AND p.body=d.content
    WHERE d.project_id=$1 ORDER BY d.created_at DESC,d.id,d.revision DESC LIMIT $2 OFFSET $3`, [project, pageSize + 1, offset]);
  return { generation, more: rows.length > pageSize, items: rows.slice(0, pageSize).map(row => ({
    projectId: project, id: row.id, generation: row.generation, revision: row.revision, latest: row.latest, title: row.title, format: row.format,
    content: row.content, digest: row.digest, criteria: row.criteria, author: row.author, createdAt: row.created_at.toISOString(),
    ...(row.source_id && row.speaker && { source: { post: row.source_id, author: row.speaker, role: row.role } }),
    ...(row.accepted_at && { acceptance: { by: row.accepted_by, evidence: row.evidence, at: new Date(row.accepted_at).toISOString() } }),
  })) };
}
