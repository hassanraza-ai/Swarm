import type { DepartmentApproval } from '../shared/departments.js';
import type { Agent, Employee, EmployeeSnapshot, Staffing } from '../shared/protocol.js';
import type { ProjectView } from '../shared/views.js';
import { baselines } from './plan-comparison.js';

interface Proposal {
  view: ProjectView;
  revision: ProjectView['revisions'][number];
  staffing: Staffing;
  employees: Employee[];
  reviewerId: string;
  computer?: Agent;
  computerName: (id: string) => string;
  department?: DepartmentApproval;
}

type Selection = { id: string; person?: EmployeeSnapshot; computer?: Agent };

function Person({ selection, review, computerName }: {
  selection?: Selection; review: boolean; computerName: Proposal['computerName'];
}) {
  if (!selection) return <>{review ? 'Final verification only' : 'No named employee'}</>;
  const { id, person, computer } = selection;
  return <>
    <bdi>{person ? person.name + ' · ' + person.title : 'Unavailable employee'}</bdi>
    <div><code>{id}</code></div>
    {review && (computer ? <>
      <bdi>{computerName(computer.runnerId)} · {computer.adapter}</bdi>
      <div><code>{computer.runnerId}</code></div>
    </> : <strong>Choose a review computer</strong>)}
  </>;
}

// Always use the last approval, even if a different draft is selected for
// the plan comparison. Drafts have no final staffing decision.
export function StaffingComparison({ view, revision, employees, staffing, reviewerId, computer, computerName, department }: Proposal) {
  const { approved } = baselines(view.revisions, revision);
  if (!approved) return null;
  const snapshot = view.previousApproval;
  if (!snapshot || snapshot.revisionId !== approved.id) {
    return <section><h3>Previous staffing unavailable</h3><p>Check assignments and independent review before approving.</p></section>;
  }
  const roster = new Map(employees.map(person => [person.id, person]));
  const before = new Map(snapshot.assignments.map(person => [person.roleId, person]));
  const after = new Map(staffing.map(row => [row.roleId, row.employeeId]));
  const rows: { label: string; from?: Selection; to?: Selection; review?: boolean }[] = [];
  for (const role of new Set([...before.keys(), ...after.keys()])) {
    const person = before.get(role), id = after.get(role);
    if (person?.id === id) continue;
    rows.push({ label: 'Role · ' + role,
      from: person && { id: person.id, person },
      to: id ? { id, person: roster.get(id) } : undefined });
  }
  const prior = snapshot.reviewer;
  const removed = !!prior && !reviewerId;
  if ((prior?.id ?? '') !== reviewerId || prior?.runnerId !== computer?.runnerId || prior?.adapter !== computer?.adapter) {
    rows.push({ label: 'Independent review', review: true,
      from: prior && { id: prior.id, person: prior, computer: prior },
      to: reviewerId ? { id: reviewerId, person: roster.get(reviewerId), computer } : undefined });
  }
  const old = approved.department;
  const departmentChanged = old?.id !== department?.id || old?.version !== department?.version;
  return <section aria-label="Staffing comparison">
    <h3>Staffing since approved revision {approved.number}</h3>
    {removed && <p role="status"><strong>This proposal removes independent review.</strong> Only final verification is selected.</p>}
    {departmentChanged && <div className="comparison-field">
      <strong>Department</strong>
      <dl>
        <div><dt>Approved</dt><dd>{old ? <>{old.name} · roster {old.version}<div><code>{old.id}</code></div></> : 'No department'}</dd></div>
        <div className="proposed"><dt>Proposed</dt><dd>{department
          ? <>Roster {department.version}<div><code>{department.id}</code></div></> : 'No department'}</dd></div>
      </dl>
    </div>}
    {!rows.length && !departmentChanged && <p>No changes to named assignments or review.</p>}
    {rows.map(({ label, from, to, review = false }) => <div className="comparison-field" key={label}>
      <strong>{label}</strong>
      <dl>
        <div><dt>Approved</dt><dd><Person selection={from} review={review} computerName={computerName}/></dd></div>
        <div className="proposed"><dt>Proposed</dt><dd><Person selection={to} review={review} computerName={computerName}/></dd></div>
      </dl>
    </div>)}
  </section>;
}
