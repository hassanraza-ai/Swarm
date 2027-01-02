import { randomUUID } from 'node:crypto';
import { employeePolicy, standardPolicy, type EmployeePolicy } from '../shared/employee-policy.js';
import type { ProjectSetup } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export async function readPolicy(db: Database, employee: string, attached = false) {
  const catalog = attached ? 'catalog.' : '';
  const { rows: [row] } = await db.query<{ rules: string | null; version: number | null }>(
    `SELECT p.rules,p.version FROM ${catalog}employees e LEFT JOIN ${catalog}employee_policies p ON p.employee_id=e.id WHERE e.id=$1
      AND NOT EXISTS (SELECT 1 FROM ${catalog}employee_retirements WHERE employee_id=e.id)`, [employee]);
  if (!row) return null;
  return row.rules === null ? standardPolicy : employeePolicy.parse({ version: row.version, rules: JSON.parse(row.rules) });
}

export async function savePolicy(db: Database, employee: string, change: EmployeePolicy) {
  const current = await readPolicy(db, employee);
  requireCondition(current, 'Employee not found', 404);
  requireCondition(change.version === current.version, 'Employee permissions changed. Reopen this employee before saving.');
  const { rules } = change;
  if (rules.computers?.length) {
    const { rows } = await db.query<{ id: string }>('SELECT id FROM runners WHERE NOT revoked');
    const active = new Set(rows.map(item => item.id));
    requireCondition(rules.computers.every(id => active.has(id)), 'Choose registered computers that have not been revoked.', 422);
  }
  const version = current.version + 1;
  await db.query(`INSERT INTO employee_policies(employee_id,version,rules) VALUES($1,$2,$3)
    ON CONFLICT(employee_id) DO UPDATE SET version=excluded.version,rules=excluded.rules`,
    [employee, version, JSON.stringify(rules)]);
  const action = 'Changed assignment permissions · version ' + version;
  await db.query('INSERT INTO employee_history(id,employee_id,action,recorded_at) VALUES($1,$2,$3,$4)',
    [randomUUID(), employee, action, new Date().toISOString()]);
  return { version, rules };
}

function canonical(url: string) { return url.toLowerCase().replace(/\.git$/, ''); }

// The installed directory is authoritative. A portable snapshot identifies the
// original contributor but cannot authorize a new lease on a different installation.
export function restriction(policy: EmployeePolicy | null, setup: ProjectSetup, mode: string, computer: string) {
  if (!policy) return 'Employee unavailable in this workspace. Revise the assignment.';
  const { rules } = policy;
  if (!(mode === 'implement' || mode === 'review') || !rules[mode]) return 'Employee cannot perform this type of work.';
  if (rules.computers && !rules.computers.includes(computer)) return 'Employee cannot use this computer.';
  if (setup.repository === 'local' ? !rules.local :
    rules.repositories && !rules.repositories.some(url => canonical(url) === canonical(setup.repository))) {
    return 'Employee cannot work in this repository.';
  }
  if (rules.minutes !== null && (!setup.limits || setup.limits.minutes > rules.minutes)) {
    return 'Employee requires a time limit of at most ' + rules.minutes + ' minutes per attempt.';
  }
}

export async function authorizeAssignment(db: Database, employee: string, setup: ProjectSetup, mode: string, computer: string) {
  const reason = restriction(await readPolicy(db, employee), setup, mode, computer);
  if (reason) requireCondition(false, reason, 422);
}
