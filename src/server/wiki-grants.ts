import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { id, taskReference, type JobInput, type ProjectSetup, type Registration } from '../shared/protocol.js';
import type { WikiRecipient, WikiSharing } from '../shared/knowledge.js';
import type { Database } from './db.js';
import { readPolicy, restriction } from './employee-access.js';
import { requireCondition } from './errors.js';
import { appendEvent } from './history.js';

// Only references and scope fingerprints live here. Never copy a grant into
// a portable project or write a page to jobs.input, checkpoints or history.
export const wikiGrantSchema = `
  CREATE TABLE IF NOT EXISTS wiki_grants (
    project_id uuid NOT NULL, job_id uuid NOT NULL, version uuid NOT NULL,
    page_id uuid, revision integer, scope_hash text, PRIMARY KEY(project_id,job_id)
  );`;
const table = (local: boolean) => local ? 'catalog.wiki_grants' : 'wiki_grants';
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const selection = { job: id, scope: z.string().regex(/^[a-f0-9]{64}$/) };
export const sharingChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('share'), ...selection, page: id, revision: z.number().int().positive(), confirm: z.literal(true) }),
  z.strictObject({ action: z.literal('revoke'), ...selection }),
]);

type Task = {
  id: string; task_id: string; mode: 'implement' | 'review'; label: string; input: JobInput;
  attempt: number; runner_id: string; adapter: string; registration: Registration;
  revision_id: string; transfers: number; version: string | null; scope_hash: string | null;
  page_id: string | null; revision: number | null; reviewed_at: string | Date | null; expires_at: Date | null;
};
type Room = { setup: ProjectSetup & { providers?: { id: string; adapters: Registration['adapters'] }[] }; generation: number };

async function options(db: Database, project: string, local: boolean, job?: string) {
  const { rows: [room] } = await db.query<Room>('SELECT setup,generation FROM projects WHERE id=$1', [project]);
  requireCondition(room, 'Project not found', 404);
  const { setup, generation } = room;
  const { rows } = await db.query<Task>(`
    SELECT j.id,j.mode,j.task_id,j.label,j.input,j.attempt,j.runner_id,j.adapter,r.registration,
      v.id AS revision_id,(SELECT COALESCE(MAX(version),0) FROM job_transfers WHERE job_id=j.id) AS transfers,
      g.version,g.page_id,g.revision,g.scope_hash,w.reviewed_at,w.expires_at
    FROM jobs j JOIN projects p ON p.id=j.project_id AND p.generation=j.generation
    JOIN runners r ON r.id=j.runner_id AND NOT r.revoked
    JOIN revisions v ON v.project_id=p.id AND v.generation=p.generation AND v.approved
    LEFT JOIN ${table(local)} g ON g.project_id=j.project_id AND g.job_id=j.id
    LEFT JOIN wiki_pages w ON w.project_id=j.project_id AND w.id=g.page_id
      AND w.revision=g.revision AND w.generation=j.generation
    WHERE j.project_id=$1 AND p.phase IN ('executing','blocked')
      AND j.mode IN ('implement','review') AND j.status IN ('queued','failed') AND j.result IS NULL
      AND j.task_id IS NOT NULL AND j.adapter IS NOT NULL ${job ? 'AND j.id=$2' : ''}
    ORDER BY j.created_at,j.id`, job ? [project, job] : [project]);
  const choices: { recipient: WikiRecipient; fingerprint: string }[] = [];
  for (const row of rows) {
    const { employee, submission, task } = row.input;
    if (!employee || task?.id !== row.task_id || !setup.runnerIds.includes(row.runner_id)) continue;
    const provider = row.registration.adapters.find(a => a.name === row.adapter && a.modes.includes(row.mode));
    const approved = setup.providers?.find(r => r.id === row.runner_id)?.adapters.find(a => a.name === row.adapter);
    if (!provider?.manifest || !isDeepStrictEqual(approved?.manifest, provider.manifest)) continue;
    const policy = await readPolicy(db, employee.id);
    if (!policy || restriction(policy, setup, row.mode, row.runner_id)) continue;
    const preview = {
      job: row.id, task: row.task_id, mode: row.mode, label: row.label, employee: employee.name, employeeId: employee.id,
      runner: row.registration.name, runnerId: row.runner_id, adapter: row.adapter, provider: provider.manifest.provider,
      attempt: row.attempt + 1, submission: submission?.sha,
    };
    // An out-and-back transfer or policy change must invalidate old consent.
    const fingerprint = digest([project, generation, row.revision_id, preview, provider.manifest, row.transfers, policy.version]);
    const active = row.scope_hash === fingerprint && !!row.reviewed_at && !!row.expires_at && row.expires_at.getTime() > Date.now();
    const pending = row.page_id && row.revision ? { id: row.page_id, revision: row.revision, active } : undefined;
    choices.push({ fingerprint, recipient: { ...preview, scope: digest([fingerprint, row.version]), pending } });
  }
  return { generation, choices };
}

export async function readSharing(db: Database, project: string, local: boolean): Promise<WikiSharing> {
  const { generation, choices } = await options(db, project, local);
  return { generation, recipients: choices.map(c => c.recipient) };
}

async function reference(db: Database, project: string, generation: number, page: string, revision: number) {
  const { rows: [row] } = await db.query(`SELECT id,revision,title,source,body,owner,reviewed_by,reviewed_at,expires_at
    FROM wiki_pages WHERE project_id=$1 AND generation=$2 AND id=$3 AND revision=$4
    AND reviewed_at IS NOT NULL AND expires_at>$5`, [project, generation, page, revision, new Date().toISOString()]);
  if (!row) return;
  const result = taskReference.safeParse({ id: row.id, revision: row.revision, title: row.title, source: row.source,
    body: row.body, owner: row.owner, verifiedBy: row.reviewed_by, verifiedAt: new Date(row.reviewed_at).toISOString(),
    expiresAt: row.expires_at.toISOString() });
  return result.success ? result.data : undefined;
}

export async function changeSharing(db: Database, project: string, local: boolean, change: z.infer<typeof sharingChange>) {
  const { generation, choices: [choice] } = await options(db, project, local, change.job);
  requireCondition(choice && choice.recipient.scope === change.scope, 'Assignment or sharing changed. Check the recipient again.');
  const { recipient, fingerprint } = choice;
  const target = recipient.mode + ' · ' + recipient.task + ' · attempt ' + recipient.attempt;
  if (change.action === 'revoke') {
    requireCondition(recipient.pending, 'Nothing is shared with this assignment.');
    await clear(db, project, change.job, local);
    await appendEvent(db, project, generation, 'Owner revoked wiki access for ' + target);
  } else {
    requireCondition(change.confirm && !recipient.pending?.active, 'Revoke the current page first.');
    requireCondition(await reference(db, project, generation, change.page, change.revision),
      'Choose a verified, unexpired page from this run.');
    await db.query(`INSERT INTO ${table(local)}(project_id,job_id,version,page_id,revision,scope_hash)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(project_id,job_id) DO UPDATE SET
      version=$3,page_id=$4,revision=$5,scope_hash=$6`,
    [project, change.job, randomUUID(), change.page, change.revision, fingerprint]);
    await appendEvent(db, project, generation, 'Owner shared one verified wiki revision for ' + target);
  }
  return readSharing(db, project, local);
}

async function clear(db: Database, project: string, job: string, local: boolean) {
  await db.query(`UPDATE ${table(local)} SET version=$3,page_id=NULL,revision=NULL,scope_hash=NULL
    WHERE project_id=$1 AND job_id=$2`, [project, job, randomUUID()]);
}

// Runs under the claim transaction. A failed reservation rolls back consent
// consumption. A committed lease, even one lost in transit, consumes it.
export async function takeWikiGrant(db: Database, project: string, job: string, local: boolean) {
  const { rowCount } = await db.query(`SELECT version FROM ${table(local)}
    WHERE project_id=$1 AND job_id=$2 AND page_id IS NOT NULL`, [project, job]);
  if (!rowCount) return;
  const { generation, choices: [choice] } = await options(db, project, local, job);
  const pending = choice?.recipient.pending;
  const page = pending?.active ? await reference(db, project, generation, pending.id, pending.revision) : undefined;
  await clear(db, project, job, local);
  await appendEvent(db, project, generation, (page ? 'Issued one wiki reference to assignment ' : 'Discarded stale wiki access for assignment ') + job);
  return page;
}
