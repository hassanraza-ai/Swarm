import { z } from 'zod';
import type { Runbook } from '../shared/knowledge.js';
import { id } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import { findPages, writePage, type wikiChange, type wikiSearch } from './knowledge.js';

export const bookKey = z.union([z.literal('company'), z.templateLiteral(['employee-', id]),
  z.templateLiteral(['department-', id])]);

// Called with the workspace catalog, never a project file. Archived departments
// stay accessible to the owner for export and deletion only.
export async function runbooks(db: Database): Promise<Runbook[]> {
  const { rows: staff } = await db.query<{ id: string; name: string; version: number }>(
    `SELECT e.id,e.name,COALESCE(p.version,0)+1 AS version FROM employees e
     LEFT JOIN employee_policies p ON p.employee_id=e.id ORDER BY e.name,e.id`);
  const { rows: groups } = await db.query<{ id: string; label: string | null; roster: string; version: number }>(
    'SELECT id,label,roster,version FROM departments ORDER BY label,id');
  return [
    { key: 'company', name: 'Company', version: 1 },
    ...groups.map(g => ({ key: 'department-' + g.id, version: g.version, archived: g.label === null,
      name: 'Department · ' + JSON.parse(g.roster).name + (g.label === null ? ' (archived)' : '') })),
    ...staff.map(e => ({ key: 'employee-' + e.id, version: e.version, name: 'Employee · ' + e.name + ' · ' + e.id.slice(0, 8) })),
  ];
}

async function resolveBook(db: Database, key: string) {
  const book = (await runbooks(db)).find(book => book.key === key);
  requireCondition(book, 'Runbook not found', 404);
  return book;
}

export async function searchBook(db: Database, key: string, search: z.infer<typeof wikiSearch>) {
  const book = await resolveBook(db, key);
  return findPages(db, key, search, book.version, true);
}

export async function changeBook(db: Database, key: string, actor: string, change: z.infer<typeof wikiChange>) {
  const book = await resolveBook(db, key);
  requireCondition(!book.archived || change.action === 'delete', 'This department is archived.');
  return writePage(db, key, actor, change, book.version, true);
}
