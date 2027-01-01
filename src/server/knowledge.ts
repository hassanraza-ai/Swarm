import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id } from '../shared/protocol.js';
import type { WikiPage, WikiResults } from '../shared/knowledge.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export const knowledgeSchema = `
  CREATE TABLE IF NOT EXISTS wiki_pages (
    project_id uuid NOT NULL REFERENCES projects(id), id uuid NOT NULL,
    generation integer NOT NULL, revision integer NOT NULL,
    title text NOT NULL, body text NOT NULL, source text NOT NULL, owner text NOT NULL,
    updated_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
    reviewed_by text, reviewed_at timestamptz, PRIMARY KEY(project_id,id)
  );
  CREATE INDEX IF NOT EXISTS wiki_recent ON wiki_pages(project_id,updated_at DESC,id);
  CREATE TABLE IF NOT EXISTS wiki_terms (
    project_id uuid NOT NULL, page_id uuid NOT NULL, term text NOT NULL,
    PRIMARY KEY(project_id,term,page_id),
    FOREIGN KEY(project_id,page_id) REFERENCES wiki_pages(project_id,id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS wiki_by_page ON wiki_terms(project_id,page_id); `;

const version = z.number().int().positive();
const field = (size: number) => z.string().trim().min(1).max(size).refine(text => !text.includes('\0'));
const fields = { title: field(140), body: field(8000), source: field(500), expiresAt: z.iso.datetime() };
const target = { id, revision: version, generation: version };
export const wikiChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), generation: version, ...fields }),
  z.strictObject({ action: z.literal('edit'), ...target, ...fields }),
  z.strictObject({ action: z.literal('verify'), ...target }),
  z.strictObject({ action: z.literal('delete'), ...target }),
]);
export const wikiSearch = z.strictObject({
  query: z.string().trim().max(200).default(''),
  includeUnverified: z.boolean().default(false),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

// A portable inverted index. Normalize identically on both databases, including
// compatibility characters. Never interpolate search input into SQL.
function words(input: string) {
  return [...new Set(input.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu))];
}

async function currentRun(db: Database, project: string) {
  const { rows: [row] } = await db.query<{ generation: number }>('SELECT generation FROM projects WHERE id=$1', [project]);
  requireCondition(row, 'Project not found', 404);
  return row.generation;
}

export async function changePage(db: Database, project: string, actor: string, change: z.infer<typeof wikiChange>) {
  const generation = await currentRun(db, project);
  requireCondition(generation === change.generation, 'The project run changed. Refresh before continuing.');
  const now = new Date().toISOString();
  const conflict = 'The page changed or is no longer available. Refresh before continuing.';
  if (change.action === 'delete' || change.action === 'verify') {
    const result = change.action === 'delete'
      ? await db.query('DELETE FROM wiki_pages WHERE project_id=$1 AND id=$2 AND revision=$3',
        [project, change.id, change.revision])
      : await db.query(`UPDATE wiki_pages SET reviewed_by=$4, reviewed_at=$5, updated_at=$5, revision=revision+1
        WHERE project_id=$1 AND id=$2 AND revision=$3 AND generation=$6 AND expires_at>$5 AND reviewed_at IS NULL`,
      [project, change.id, change.revision, actor, now, generation]);
    requireCondition(result.rowCount, conflict);
    return { id: change.id };
  }
  const expires = new Date(change.expiresAt).toISOString();
  requireCondition(expires > now, 'Set an expiry in the future.', 422);
  const page = change.action === 'create' ? randomUUID() : change.id;
  const values = [project, page, generation, change.title, change.body, change.source, actor, now, expires];
  if (change.action === 'create') {
    await db.query(`INSERT INTO wiki_pages(project_id,id,generation,title,body,source,owner,updated_at,expires_at,revision)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`, values);
  } else {
    const result = await db.query(`UPDATE wiki_pages SET generation=$3,title=$4,body=$5,source=$6,owner=$7,
      updated_at=$8,expires_at=$9,revision=revision+1,reviewed_at=NULL,reviewed_by=NULL
      WHERE project_id=$1 AND id=$2 AND revision=$10`, [...values, change.revision]);
    requireCondition(result.rowCount, conflict);
    await db.query('DELETE FROM wiki_terms WHERE project_id=$1 AND page_id=$2', [project, page]);
  }
  const terms = words([change.title, change.source, change.body].join(' ')).filter(term => term.length <= 128);
  for (let i = 0; i < terms.length; i += 200) {
    const batch = terms.slice(i, i + 200);
    const tuples = batch.map((_, index) => '($1,$2,$' + (index + 3) + ')');
    await db.query('INSERT INTO wiki_terms(project_id,page_id,term) VALUES ' + tuples.join(','), [project, page, ...batch]);
  }
  return { id: page };
}

type PageRow = {
  id: string; title: string; source: string; body: string; owner: string; revision: number;
  generation: number; updated_at: Date; reviewed_by: string | null; reviewed_at: string | Date | null; expires_at: Date;
};
export async function searchPages(db: Database, project: string, search: z.infer<typeof wikiSearch>): Promise<WikiResults> {
  const generation = await currentRun(db, project);
  const terms = words(search.query);
  requireCondition(!search.query || terms.length && terms.length <= 12 && terms.every(term => term.length <= 128),
    'Search for up to 12 words, each at most 128 characters.', 422);
  const now = new Date().toISOString();
  const match = terms.length ? `AND id IN (
    SELECT page_id FROM wiki_terms WHERE project_id=$1 AND term IN (${terms.map((_, i) => '$' + (i + 6)).join(',')})
    GROUP BY page_id HAVING COUNT(*)=${terms.length})` : '';
  const { rows } = await db.query<PageRow>(`SELECT id, title, source, body, owner, generation, revision,
    updated_at, reviewed_by, reviewed_at, expires_at FROM wiki_pages WHERE project_id=$1
    AND ($2 OR (generation=$3 AND reviewed_at IS NOT NULL AND expires_at>$4)) ${match}
    ORDER BY updated_at DESC,id LIMIT 21 OFFSET $5`,
  [project, search.includeUnverified, generation, now, search.offset, ...terms]);
  const pages = rows.slice(0, 20).map((row): WikiPage => ({
    projectId: project, id: row.id, title: row.title, body: row.body, source: row.source, owner: row.owner,
    revision: row.revision, generation: row.generation, updatedAt: row.updated_at.toISOString(),
    expiresAt: row.expires_at.toISOString(), reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at && new Date(row.reviewed_at).toISOString(),
    status: row.expires_at.toISOString() <= now ? 'expired' : row.generation !== generation ? 'outdated'
      : row.reviewed_at ? 'verified' : 'proposal',
  }));
  return { generation, pages, more: rows.length > 20 };
}
