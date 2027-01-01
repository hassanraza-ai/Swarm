import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id } from '../shared/protocol.js';
import type { Department, Roster } from '../shared/departments.js';
import type { Database } from './db.js';
import { directory } from './employees.js';
import { requireCondition } from './errors.js';

export const departmentSchema = `
  CREATE TABLE IF NOT EXISTS departments (
    id uuid PRIMARY KEY, version integer NOT NULL, label text UNIQUE, roster text NOT NULL
  );`;

const roster = z.strictObject({
  name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),
  director: id, members: z.array(id).min(1).max(100),
}).refine(d => new Set(d.members).size === d.members.length && d.members.includes(d.director),
  'Include the director and list each member once.');
const existing = { id, version: z.number().int().positive() };
export const departmentChange = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('create'), roster }),
  z.strictObject({ type: z.literal('edit'), ...existing, roster }),
  z.strictObject({ type: z.literal('archive'), ...existing }),
]);

export async function departments(db: Database): Promise<Department[]> {
  const { rows } = await db.query<{ id: string; version: number; roster: string }>(
    'SELECT id,version,roster FROM departments WHERE label IS NOT NULL ORDER BY label');
  return rows.map(({ id, version, roster: raw }) => ({ id, version, ...roster.parse(JSON.parse(raw)) }));
}

// The workspace catalog owns these groups. Only approved assignment snapshots
// travel with projects. Group membership never authorizes an assignment.
export async function changeDepartment(db: Database, change: z.infer<typeof departmentChange>) {
  const groups = await departments(db);
  const previous = change.type === 'create' ? undefined : groups.find(group => group.id === change.id);
  requireCondition(change.type === 'create' || (previous && change.version === previous.version),
    'This department changed. Reload the roster before saving.');
  const next = change.type === 'archive' ? undefined : change.roster;
  const label = next?.name.normalize('NFKC').toLowerCase() ?? null;
  const department = previous?.id ?? randomUUID();
  if (next) {
    const people = new Set((await directory(db)).map(person => person.id));
    requireCondition(next.members.every(member => people.has(member)), 'Select current workspace employees.', 422);
    requireCondition(!groups.some(group => group.id !== department && group.name.normalize('NFKC').toLowerCase() === label),
      'A department already uses this name.');
  }
  if (!previous) {
    await db.query('INSERT INTO departments(id,version,label,roster) VALUES($1,1,$2,$3)',
      [department, label, JSON.stringify(next)]);
  } else {
    const result = await db.query(`UPDATE departments SET version=version+1,label=$3,roster=COALESCE($4,roster)
      WHERE id=$1 AND version=$2 AND label IS NOT NULL`,
    [department, previous.version, label, next ? JSON.stringify(next) : null]);
    requireCondition(result.rowCount, 'This department changed. Reload the roster before saving.');
  }
  const members = new Set([...(previous?.members ?? []), ...(next?.members ?? [])]);
  const now = new Date().toISOString();
  for (const member of members) {
    const title = (group?: Roster) => group?.members.includes(member)
      ? group.name + (member === group.director ? ' · Director' : ' · Member') : undefined;
    const before = title(previous);
    const after = title(next);
    if (before === after) continue;
    const action = !after ? 'Left department ' + before : !before ? 'Joined department ' + after
      : 'Department changed from ' + before + ' to ' + after;
    await db.query('INSERT INTO employee_history(id,employee_id,action,recorded_at) VALUES($1,$2,$3,$4)',
      [randomUUID(), member, action, now]);
  }
  return { id: department, version: (previous?.version ?? 0) + 1 };
}
