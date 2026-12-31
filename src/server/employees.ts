import { randomUUID } from 'node:crypto';
import type { Employee, Hire, Plan, Staffing } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

// Directory entries belong to one installed workspace. A portable package carries
// only snapshots of the people explicitly assigned to its approved revisions.
export const directorySchema = `
  CREATE TABLE IF NOT EXISTS employees (
    id uuid PRIMARY KEY, name text NOT NULL, title text NOT NULL,
    manager_id uuid REFERENCES employees(id)
  );`;
export const staffingSchema = `
  CREATE TABLE IF NOT EXISTS staffing (
    revision_id uuid NOT NULL REFERENCES revisions(id), role_id text NOT NULL,
    employee_id uuid NOT NULL, name text NOT NULL, title text NOT NULL,
    PRIMARY KEY (revision_id, role_id)
  );`;

export async function directory(db: Database): Promise<Employee[]> {
  return (await db.query<Employee>(
    'SELECT id, name, title, manager_id AS "managerId" FROM employees ORDER BY name,id')).rows;
}

export async function hire(db: Database, profile: Hire): Promise<Employee> {
  if (profile.managerId) {
    const manager = await db.query('SELECT 1 FROM employees WHERE id=$1', [profile.managerId]);
    requireCondition(manager.rowCount, 'Manager not found', 422);
  }
  // Only existing managers are selectable on creation, so a new hire cannot form a cycle.
  const person = { id: randomUUID(), ...profile };
  await db.query('INSERT INTO employees(id,name,title,manager_id) VALUES($1,$2,$3,$4)',
    [person.id, person.name, person.title, person.managerId]);
  return person;
}

export async function assignPeople(db: Database, revisionId: string, plan: Plan, staffing: Staffing) {
  if (!staffing.length) return;
  const employees = await directory(db);
  const assigned = new Set<string>();
  for (const { roleId, employeeId } of staffing) {
    const person = employees.find(item => item.id === employeeId);
    requireCondition(person, 'Employee not found', 422);
    requireCondition(plan.roles.some(role => role.id === roleId) && !assigned.has(roleId),
      'Each assignment must reference a distinct role in this plan', 422);
    assigned.add(roleId);
    await db.query('INSERT INTO staffing(revision_id,role_id,employee_id,name,title) VALUES($1,$2,$3,$4,$5)',
      [revisionId, roleId, employeeId, person.name, person.title]);
  }
}

export async function assignments(db: Database, revisionId: string) {
  return (await db.query<{ roleId: string; id: string; name: string; title: string }>(
    'SELECT role_id AS "roleId", employee_id AS id, name, title FROM staffing WHERE revision_id=$1 ORDER BY role_id',
    [revisionId])).rows;
}

export async function occupied(db: Database) {
  const result = await db.query<{ id: string | null }>(
    "SELECT input->'employee'->>'id' AS id FROM jobs WHERE status='running' AND mode='implement'");
  return result.rows.flatMap(row => row.id ? [row.id] : []);
}
