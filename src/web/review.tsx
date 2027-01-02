import { comparisonAttempts } from '../shared/comparison.js';
import { StaffingComparison } from './staffing-comparison.js';
import { commandText, PlanComparison } from './plan-comparison.js';
import type { DepartmentApproval } from '../shared/departments.js';
import { useDepartments } from './departments.js';
import { ProviderNotice } from './adapter-details.js';
import { useRef, useState } from 'react';
import type { Employee, Reviewer, Staffing } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

type Revision = ProjectView['revisions'][number];

export function Review({ view, revision, runners, employees, staffing, suggestedReviewer, departmentApprovals, mailbox, busy, approve }: {
  view: ProjectView; revision: Revision; runners: RunnerView[]; employees: Employee[]; staffing: Staffing;
  departmentApprovals?: boolean; suggestedReviewer?: string | null; mailbox?: string; busy: boolean; approve: (review?: Reviewer, department?: DepartmentApproval) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { setup, base } = view.project;
  const runnerName = (id: string) => runners.find(item => item.id === id)?.name ?? 'Unavailable computer';
  const { plan, number } = revision;
  const [employeeId, setEmployee] = useState(suggestedReviewer ?? '');
  const [computer, setComputer] = useState('');
  const people = employees.filter(item => !item.paused && !staffing.some(person => person.employeeId === item.id));
  const choices = runners.filter(item => !item.revoked && setup.runnerIds.includes(item.id)).flatMap(runner =>
    runner.adapters.filter(item => item.modes.includes('review')).map(item => ({
      runnerId: runner.id, adapter: item.name, key: runner.id + '/' + item.name,
    })));
  const selected = choices.find(item => item.key === computer);
  const managed = !!departmentApprovals && !setup.direct && !!setup.limits;
  const [open, setOpen] = useState(false);
  const { groups, stale, loaded } = useDepartments(managed && open);
  const [choice, choose] = useState<DepartmentApproval>();
  const group = groups.find(group => group.id === choice?.id);
  const changed = choice && (!managed || stale || !loaded || !group || group.version !== choice.version ||
    setup.limits?.attempts !== choice.attempts || setup.limits.minutes !== choice.minutes);
  const missing = group ? plan.roles.filter(role => {
    const member = staffing.find(s => s.roleId === role.id)?.employeeId;
    return !member || member === group.director || !group.members.includes(member);
  }) : [];
  const compare = !!setup.direct?.compare;
  const valid = (!compare || !!employeeId) && (!choice || (!changed && !missing.length && group?.director === employeeId)) &&
    (!employeeId || (selected && people.some(item => item.id === employeeId)));
  return <>
    <button type="button" disabled={busy} className="button" aria-haspopup="dialog"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>Review and start</button>
    <dialog className="review-sheet" aria-labelledby="review-title" ref={dialog} onClose={() => setOpen(false)}>
      <header className="section-head"><h2 id="review-title">Review revision {number}</h2>
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Back</button></header>
      <p><strong>{setup.name}</strong> · {setup.repository} · {setup.branch} · Planned at <code>{base?.slice(0, 12)}</code></p>
      <section><h3>Objective</h3><p className="preserve">{setup.objective}</p>
        {setup.constraints && <p className="preserve">{setup.constraints}</p>}</section>
      {open && <PlanComparison revisions={view.revisions} revision={revision} computer={runnerName}/>}
      <section><h3>Work approved by this decision</h3>
        <p>{plan.summary}</p>
        {plan.tasks.map(task => {
          const role = plan.roles.find(item => item.id === task.role)!;
          const employee = employees.find(item => item.id === staffing.find(s => s.roleId === role.id)?.employeeId);
          return <details key={task.id} open={!!setup.direct}><summary>{task.title} · <code>{task.id}</code></summary>
            <p>{employee?.name ?? role.title} · {runnerName(role.agent.runnerId)} · {role.agent.adapter}</p>
            <p>{task.instructions}</p>
            {!!task.dependsOn.length && <p>After · {task.dependsOn.join(', ')}</p>}
            <ul>{task.acceptance.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
          </details>;
        })}
        <p>Eligible computers include {setup.runnerIds.map(runnerName).join(', ')}. A compatible computer may take over interrupted work.</p>
      </section>
      {view.project.budget && <section><h3>Agent budget</h3>
        <p>{view.project.budget.attempts - view.project.budget.used} attempts remaining · {view.project.budget.minutes} minutes per attempt</p>
        <p>Expect at least {compare ? comparisonAttempts : plan.tasks.length * (employeeId ? 2 : 1)} more attempts for this plan.
          Work will wait if you reach your limit. Provider cost is unknown.</p>
      </section>}
      <ProviderNotice runners={runners.filter(r => !r.revoked && setup.runnerIds.includes(r.id))}/>
      {managed && (!!groups.length || choice || stale) && <section><h3>Department</h3>
        <label>Assign to department<select aria-label="Assign to department" value={choice?.id ?? ''}
          onChange={event => {
            const next = groups.find(item => item.id === event.target.value);
            choose(next && { id: next.id, version: next.version, ...setup.limits! });
            setEmployee(next?.director ?? suggestedReviewer ?? '');
            setComputer('');
          }}>
          <option value="">No department</option>
          {choice && !group && <option value={choice.id} disabled>Unavailable department</option>}
          {groups.map(d => <option key={d.id} value={d.id} disabled={stale}>{d.name}</option>)}
        </select></label>
        {stale && <p role="alert">Department updates paused. Retrying…</p>}
        {changed && loaded && <p role="alert">Roster or budget changed. Clear this choice and select the department again.</p>}
        {group && <>
          <p>The director reviews every task. All roles, reviews and repairs share this run’s attempt limit.
            The project records the department name, ID, roster version, director and limits at approval.
            Future roster edits leave these assignments in place.</p>
          {!!missing.length && <p role="alert">Go back and assign these roles to members other than the director · {missing.map(r => r.title).join(', ')}</p>}
        </>}
      </section>}
      <section><h3>Independent task review</h3>
        {compare && <p>Each solution gets one review against the same checklist, with no automatic repairs.
          Exactly one passing solution advances to verification. A tie or two failures stop the run for revision.</p>}
        <label>Reviewer<select disabled={!!choice} value={employeeId} onChange={event => { setEmployee(event.target.value); setComputer(''); }}>
          <option value="">{compare ? 'Choose an independent reviewer' : 'Use final verification only'}</option>
          {employeeId && !people.some(person => person.id === employeeId) &&
            <option disabled value={employeeId}>Reviewer unavailable · choose again</option>}
          {people.map(item => <option key={item.id} value={item.id}>{item.name} · {item.title}</option>)}
        </select></label>
        {!people.length && <p>Hire or resume a separate employee to review this plan.</p>}
        {employeeId && <>
          <label>Review computer<select value={computer} onChange={event => setComputer(event.target.value)}>
            <option value="">Choose a computer and adapter</option>
            {choices.map(item => <option key={item.key} value={item.key}>{runnerName(item.runnerId)} · {item.adapter}</option>)}
          </select></label>
          {!choices.length && <p>No eligible runner advertises review support.</p>}
          {!compare && <p>A separate checkout checks each submitted commit. Rejection allows up to two automatic repairs per task.
            This can add up to {5 * plan.tasks.length} adapter calls before retries. Two failed repairs need a new plan.</p>}
          {selected && plan.roles.some(item => item.agent.runnerId === selected.runnerId) &&
            <p>The reviewer shares a computer with an implementer.</p>}
        </>}
      </section>
      {open && <StaffingComparison view={view} revision={revision} employees={employees} staffing={staffing}
        reviewerId={employeeId} computer={selected} computerName={runnerName} department={choice}/>}
      <section><h3>Execution and publication</h3>
        <p>Agents can change files and run tools. {employeeId ? 'A changed target requires a new plan.' : 'Delivery integrates against the current branch tip.'} Verification commands run repository code on {runnerName(setup.publisherId)}. Review each command before starting.</p>
        <ul>{plan.checks.map((check, index) => <li key={index}>
          <code className="preserve">{commandText(check)}</code></li>)}</ul>
        <p>{setup.repository === 'local' ? 'You decide whether to apply the verified local branch.' :
          'Runners can push work branches. After verification, the publisher can open one draft pull request for this run. You decide when to request review and merge on GitHub.'}</p>
        {mailbox && <p><strong>Share with {mailbox}</strong> · Issue readers can see task titles, dependencies, roles, employee names, attempts and commit IDs.
          {employeeId && ' Each submission and repair is posted before review. Acceptance is posted separately.'}</p>}
      </section>
      <button type="button" className="button" disabled={busy || !valid} onClick={() => {
        dialog.current?.close();
        approve(employeeId && selected ? { employeeId, runnerId: selected.runnerId, adapter: selected.adapter } : undefined, choice);
      }}>Approve revision {number} and start</button>
    </dialog>
  </>;
}
