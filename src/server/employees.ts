import type { EmployeeAssignment, EmployeePreview } from '../shared/impact.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Employee, Hire, Plan, StaffAction, Staffing } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

// Directory entries belong to one installed workspace. A portable package carries
// only snapshots of the people explicitly assigned to its approved revisions.
export const directorySchema = `
  CREATE TABLE IF NOT EXISTS employees (
    id uuid PRIMARY KEY, name text NOT NULL, title text NOT NULL,
    manager_id uuid REFERENCES employees(id)
  );
  CREATE TABLE IF NOT EXISTS employee_policies (
    employee_id uuid PRIMARY KEY REFERENCES employees(id), version integer NOT NULL, rules text NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employee_pauses (
    employee_id uuid PRIMARY KEY REFERENCES employees(id)
  );
  CREATE TABLE IF NOT EXISTS employee_retirements (
    employee_id uuid PRIMARY KEY REFERENCES employees(id), retired_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employee_history (
    id uuid PRIMARY KEY, employee_id uuid NOT NULL REFERENCES employees(id),
    action text NOT NULL, recorded_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS employee_history_by_person ON employee_history(employee_id,recorded_at DESC);`;
export const staffingSchema = `
  CREATE INDEX IF NOT EXISTS jobs_pending_idx ON jobs(status) WHERE status IN ('running','queued');
  CREATE TABLE IF NOT EXISTS staffing (
    revision_id uuid NOT NULL REFERENCES revisions(id), role_id text NOT NULL,
    employee_id uuid NOT NULL, name text NOT NULL, title text NOT NULL,
    PRIMARY KEY (revision_id, role_id)
  );
  CREATE TABLE IF NOT EXISTS department_runs (
    revision_id uuid PRIMARY KEY REFERENCES revisions(id), department_id uuid NOT NULL,
    name text NOT NULL, version integer NOT NULL, attempts integer NOT NULL, minutes integer NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reviewers (
    revision_id uuid PRIMARY KEY REFERENCES revisions(id), employee_id uuid NOT NULL,
    name text NOT NULL, title text NOT NULL, runner_id uuid NOT NULL, adapter text NOT NULL
  );`;

export async function directory(db: Database): Promise<Employee[]> {
  const { rows } = await db.query<Employee & { retirement: string | null }>(`
    SELECT e.id,e.name,e.title,e.manager_id AS "managerId",(p.employee_id IS NOT NULL) AS paused,
      r.employee_id AS retirement FROM employees e
    LEFT JOIN employee_pauses p ON p.employee_id=e.id
    LEFT JOIN employee_retirements r ON r.employee_id=e.id ORDER BY e.name,e.id`);
  return rows.map(({ retirement, ...person }) => retirement ? { ...person, retired: true } : person);
}

export async function hire(db: Database, profile: Hire): Promise<Employee> {
  if (profile.managerId) {
    const manager = await db.query(`SELECT 1 FROM employees WHERE id=$1 AND NOT EXISTS
      (SELECT 1 FROM employee_retirements WHERE employee_id=$1)`, [profile.managerId]);
    requireCondition(manager.rowCount, 'Manager not found', 422);
  }
  // Only existing managers are selectable on creation, so a new hire cannot form a cycle.
  const person = { id: randomUUID(), ...profile, paused: false };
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
    requireCondition(!person.paused, 'Resume ' + person.name + ' before assigning new work.', 409);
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

export async function reviewerFor(db: Database, revision: string) {
  const { rows } = await db.query<{ id: string; name: string; title: string; runnerId: string; adapter: string }>(
    'SELECT employee_id AS id,name,title,runner_id AS "runnerId",adapter FROM reviewers WHERE revision_id=$1', [revision]);
  return rows[0];
}

export async function occupied(db: Database) {
  const result = await db.query<{ id: string | null }>(
    "SELECT input->'employee'->>'id' AS id FROM jobs WHERE status='running' AND mode IN ('implement','review')");
  return result.rows.flatMap(row => row.id ? [row.id] : []);
}

// Use the employee snapshot on the job. Staffing alone misses transfers
// and includes work that has not reached the queue yet.
export async function employeeQueue(db: Database, id: string) {
  return (await db.query<EmployeeAssignment>(`
    SELECT j.id,j.label,j.mode,j.status,j.adapter,j.attempt,j.generation,
      (SELECT COALESCE(MAX(version),0) FROM job_transfers WHERE job_id=j.id) AS transfers,
      j.runner_id AS "runnerId",p.id AS "projectId",p.setup->>'name' AS "projectName"
    FROM jobs j JOIN projects p ON p.id=j.project_id
    WHERE j.status IN ('running','queued') AND (j.status='running' OR j.generation=p.generation)
      AND j.input->'employee'->>'id'=$1`, [id])).rows;
}

export async function previewEmployee(db: Database, id: string, local?: EmployeeAssignment[]): Promise<EmployeePreview> {
  const { rows: [state] } = await db.query<{ paused: boolean; changes: string }>(`
    SELECT (p.employee_id IS NOT NULL) AS paused,
      (SELECT CAST(count(*) AS TEXT) FROM employee_history WHERE employee_id=e.id) AS changes
    FROM employees e LEFT JOIN employee_pauses p ON p.employee_id=e.id WHERE e.id=$1`, [id]);
  requireCondition(state, 'Employee not found', 404);
  const assignments = local ?? await employeeQueue(db, id);
  assignments.sort((a, b) => b.status.localeCompare(a.status) ||
    a.projectId.localeCompare(b.projectId) || a.id.localeCompare(b.id));
  // Include history so a pause/resume in another session invalidates an
  // old confirmation even if every job is still queued.
  const preview = createHash('sha256').update(JSON.stringify([id, state, assignments])).digest('hex');
  return { employeeId: id, paused: state.paused, assignments, preview };
}

export async function manageEmployee(db: Database, id: string, change: StaffAction, local?: EmployeeAssignment[]) {
  const people = new Map((await directory(db)).map(person => [person.id, person]));
  const person = people.get(id);
  requireCondition(person, 'Employee not found', 404);
  requireCondition(!person.retired, 'Restore this employee before changing assignments or reporting lines.');
  let action: string;
  if (change.type === 'pause') {
    if (change.preview) {
      const current = await previewEmployee(db, id, local);
      requireCondition(current.preview === change.preview && current.paused !== change.paused,
        'Assignments or employee settings changed. Review the current queue and try again.');
    }
    if (person.paused === change.paused) return person;
    if (change.paused) await db.query('INSERT INTO employee_pauses(employee_id) VALUES ($1)', [id]);
    else await db.query('DELETE FROM employee_pauses WHERE employee_id=$1', [id]);
    person.paused = change.paused;
    action = change.paused ? 'Paused new assignments' : 'Resumed assignments';
  } else {
    if (person.managerId === change.managerId) return person;
    const seen = new Set([id]);
    let next = change.managerId;
    while (next) {
      requireCondition(!seen.has(next), 'An employee cannot report to themselves or a member of their own reporting chain.', 422);
      seen.add(next);
      const manager = people.get(next);
      requireCondition(manager && !manager.retired, 'Select a current manager', 422);
      next = manager.managerId;
    }
    await db.query('UPDATE employees SET manager_id=$2 WHERE id=$1', [id, change.managerId]);
    person.managerId = change.managerId;
    action = 'Reports to ' + (change.managerId ? people.get(change.managerId)!.name : 'Owner');
  }
  await db.query('INSERT INTO employee_history(id,employee_id,action,recorded_at) VALUES($1,$2,$3,$4)',
    [randomUUID(), id, action, new Date().toISOString()]);
  return person;
}
