import { createHash, randomUUID } from 'node:crypto';
import type { Responsibility, RetirementChange, RetirementPreview } from '../shared/retirement.js';
import type { Database } from './db.js';
import { departments } from './departments.js';
import { directory } from './employees.js';
import { requireCondition } from './errors.js';
import { readRoutine } from './routines.js';
import { teams } from './teams.js';

// A reviewer may have no queued job until an implementation is submitted.
// Include current approval snapshots, direct proposals and unresolved leases.
// Historic approvals and the contributors to completed work are immutable.
export async function projectResponsibilities(db: Database, employee: string, local = false) {
  const schedule = local ? 'catalog.recurring_work' : 'recurring_work';
  const direct = `(p.setup->'direct'->>'employeeId'=$1 OR p.setup->'direct'->'compare'->>'employeeId'=$1)`;
  const { rows } = await db.query<Responsibility>(`
    SELECT 'project' AS kind,p.id,p.setup->>'name' AS name FROM projects p
    WHERE EXISTS (SELECT 1 FROM jobs j WHERE j.project_id=p.id AND j.status='running'
        AND j.input->'employee'->>'id'=$1)
      OR (p.phase NOT IN ('cancelled','delivered') AND (
        ${direct}
        OR EXISTS (SELECT 1 FROM jobs j WHERE j.project_id=p.id AND j.generation=p.generation
          AND j.status IN ('queued','failed') AND j.input->'employee'->>'id'=$1)
        OR EXISTS (SELECT 1 FROM revisions r WHERE r.project_id=p.id AND r.generation=p.generation
          AND r.approved AND (EXISTS (SELECT 1 FROM staffing s WHERE s.revision_id=r.id AND CAST(s.employee_id AS TEXT)=$1)
            OR EXISTS (SELECT 1 FROM reviewers v WHERE v.revision_id=r.id AND CAST(v.employee_id AS TEXT)=$1)))))
    UNION ALL
    SELECT 'schedule',p.id,p.setup->>'name' FROM projects p JOIN ${schedule} w ON w.project_id=p.id
    WHERE w.state='active' AND ${direct}`, [employee]);
  const items: Responsibility[] = [];
  for (const item of rows) {
    // The scheduler may already consider a stored timer obsolete if the
    // owner changed the scope or requested a new revision.
    if (item.kind !== 'schedule' || (await readRoutine(db, item.id, local)).routine?.state === 'active') items.push(item);
  }
  return items;
}

export async function retirement(db: Database, id: string, change?: RetirementChange,
  local?: Responsibility[]): Promise<RetirementPreview> {
  const people = await directory(db);
  const person = people.find(item => item.id === id);
  requireCondition(person, 'Employee not found', 404);
  const retired = !!person.retired;
  const responsibilities: Responsibility[] = [];
  if (!retired) {
    responsibilities.push(...(local ?? await projectResponsibilities(db, id)));
    for (const report of people) {
      if (report.managerId === id) responsibilities.push({ kind: 'report', id: report.id, name: report.name });
    }
    for (const group of await departments(db)) {
      if (group.members.includes(id)) responsibilities.push({ kind: 'department', id: group.id, name: group.name });
    }
    for (const team of await teams(db)) {
      if (team.members.includes(id) || team.reviewerId === id) {
        responsibilities.push({ kind: 'team', id: team.id, name: team.name });
      }
    }
    responsibilities.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }
  const { rows: [version] } = await db.query(
    'SELECT count(*) AS changes FROM employee_history WHERE employee_id=$1', [id]);
  const preview = createHash('sha256').update(JSON.stringify([person, version, responsibilities])).digest('hex');
  const view = { employeeId: id, retired, responsibilities, preview };
  if (!change) return view;
  requireCondition(change.preview === preview && change.retired !== retired,
    'This employee or their responsibilities changed. Refresh the preview.');
  requireCondition(!responsibilities.length, 'Resolve the listed responsibilities before retiring this employee.');
  const now = new Date().toISOString();
  const manager = people.find(item => item.id === person.managerId);
  if (change.retired) {
    if (!person.paused) await db.query('INSERT INTO employee_pauses(employee_id) VALUES($1)', [id]);
    await db.query('INSERT INTO employee_retirements(employee_id,retired_at) VALUES($1,$2)', [id, now]);
    await db.query('UPDATE employees SET manager_id=NULL WHERE id=$1', [id]);
  } else {
    await db.query('DELETE FROM employee_retirements WHERE employee_id=$1', [id]);
  }
  const action = change.retired ? 'Retired · Previously reported to ' + (manager?.name ?? 'Owner')
    : 'Restored · Assignments paused';
  await db.query('INSERT INTO employee_history(id,employee_id,action,recorded_at) VALUES($1,$2,$3,$4)',
    [randomUUID(), id, action, now]);
  return retirement(db, id, undefined, local);
}
