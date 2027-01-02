import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id, runLimits, type Plan, type ProjectSetup, type Reviewer, type Staffing } from '../shared/protocol.js';
import type { Department, DepartmentApproval, DepartmentReceipt, Roster } from '../shared/departments.js';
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
    const people = new Set((await directory(db)).filter(person => !person.retired).map(person => person.id));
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

export const departmentApproval = z.strictObject({ ...existing, ...runLimits.shape });

// A department run has one level of delegation. Only named staff may execute
// its fixed plan. The director reviews each commit using the normal review
// path, so repairs, interruptions and reviews consume the same run budget.
export async function assignDepartment(db: Database, revision: string, setup: ProjectSetup,
  plan: Plan, staffing: Staffing, review: Reviewer | undefined, choice: DepartmentApproval) {
  requireCondition(!setup.direct && setup.limits, 'Choose a managed plan with an attempt limit.', 422);
  requireCondition(choice.attempts === setup.limits.attempts && choice.minutes === setup.limits.minutes,
    'The run budget changed. Review it again before assigning the department.');
  const group = (await departments(db)).find(d => d.id === choice.id);
  requireCondition(group && group.version === choice.version, 'Department changed. Review the current roster.');
  requireCondition(review?.employeeId === group.director, 'Select the department director as reviewer.', 422);
  requireCondition(staffing.length === plan.roles.length && staffing.every(s =>
    s.employeeId !== group.director && group.members.includes(s.employeeId)),
  'Assign every role to a department member other than the director.', 422);
  await db.query(`INSERT INTO department_runs(revision_id,department_id,name,version,attempts,minutes)
    VALUES($1,$2,$3,$4,$5,$6)`, [revision, group.id, group.name, group.version, choice.attempts, choice.minutes]);
  return group.name;
}

export async function departmentReceipts(db: Database, project: string) {
  const { rows } = await db.query<DepartmentReceipt & { revision: string }>(`
    SELECT d.revision_id AS revision,d.department_id AS id,d.name,d.version,d.attempts,d.minutes,
      v.employee_id AS director,v.name AS "directorName"
    FROM department_runs d JOIN revisions r ON r.id=d.revision_id
    JOIN reviewers v ON v.revision_id=d.revision_id WHERE r.project_id=$1`, [project]);
  return new Map(rows.map(({ revision, ...receipt }) => [revision, receipt]));
}
