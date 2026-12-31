import { useRef } from 'react';
import type { Employee, Plan, Staffing } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

type Revision = ProjectView['revisions'][number];

export function changes(before: Plan, after: Plan) {
  const updated = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const old = new Map(before.tasks.map(task => [task.id, task]));
  const current = new Set(after.tasks.map(task => task.id));
  return {
    added: after.tasks.filter(task => !old.has(task.id)).map(task => task.title),
    removed: before.tasks.filter(task => !current.has(task.id)).map(task => task.title),
    edited: after.tasks.filter(task => old.has(task.id) && updated(old.get(task.id), task)).map(task => task.title),
    checks: updated(before.checks, after.checks),
    team: updated(before.teams, after.teams) || updated(before.roles, after.roles),
    summary: before.summary !== after.summary,
  };
}

function Difference({ previous, revision }: { previous: Revision; revision: Revision }) {
  const diff = changes(previous.plan, revision.plan);
  const notes = [diff.summary && 'Summary', diff.team && 'Team or tools', diff.checks && 'Checks'].filter(Boolean);
  return <section><h3>Changes since revision {previous.number}</h3>
    {notes.length > 0 && <p>{notes.join(' · ')} changed</p>}
    <p>{diff.added.length} tasks added · {diff.edited.length} edited · {diff.removed.length} removed</p>
    {!!diff.added.length && <p><strong>Added</strong> · {diff.added.join(', ')}</p>}
    {!!diff.edited.length && <p><strong>Edited</strong> · {diff.edited.join(', ')}</p>}
    {!!diff.removed.length && <p><strong>Removed</strong> · {diff.removed.join(', ')}</p>}
  </section>;
}

export function Review({ view, revision, runners, employees, staffing, mailbox, busy, approve }: {
  view: ProjectView; revision: Revision; runners: RunnerView[]; employees: Employee[]; staffing: Staffing;
  mailbox?: string; busy: boolean; approve: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { setup, base } = view.project;
  const runnerName = (id: string) => runners.find(item => item.id === id)?.name ?? 'Unavailable computer';
  const { plan, number } = revision;
  const prior = view.revisions.find(other => other.number < number);
  return <>
    <button type="button" disabled={busy} className="button" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>Review and start</button>
    <dialog className="review-sheet" aria-labelledby="review-title" ref={dialog}>
      <header className="section-head"><h2 id="review-title">Review revision {number}</h2>
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Back</button></header>
      <p><strong>{setup.name}</strong> · {setup.repository} · {setup.branch} · Planned at <code>{base?.slice(0, 12)}</code></p>
      <section><h3>Objective</h3><p className="preserve">{setup.objective}</p>
        {setup.constraints && <p className="preserve">{setup.constraints}</p>}</section>
      {prior && <Difference previous={prior} revision={revision}/>}
      <section><h3>Work approved by this decision</h3>
        <p>{plan.summary}</p>
        {plan.tasks.map(task => {
          const role = plan.roles.find(item => item.id === task.role)!;
          const employee = employees.find(item => item.id === staffing.find(s => s.roleId === role.id)?.employeeId);
          return <details key={task.id}><summary>{task.title}</summary>
            <p>{employee?.name ?? role.title} · {runnerName(role.agent.runnerId)} · {role.agent.adapter}</p>
            <p>{task.instructions}</p>
            <ul>{task.acceptance.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
          </details>;
        })}
        <p>Eligible computers include {setup.runnerIds.map(runnerName).join(', ')}. A compatible computer may take over interrupted work.</p>
      </section>
      <section><h3>Execution and publication</h3>
        <p>Agents can change files and run tools. Delivery integrates against the current branch tip. Verification commands run repository code on {runnerName(setup.publisherId)}. Review each command before starting.</p>
        <ul>{plan.checks.map(({ executable, args }, index) => <li key={index}>
          <code>{executable} {args.map(arg => JSON.stringify(arg)).join(' ')}</code></li>)}</ul>
        <p>{setup.repository === 'local' ? 'You decide whether to apply the verified local branch.' :
          'Runners can push work branches. After verification, the publisher can open a pull request. You decide whether to merge.'}</p>
        {mailbox && <p><strong>Share with {mailbox}</strong> · Issue readers can see task titles, dependencies, roles, employee names, attempts and commit IDs.</p>}
      </section>
      <button type="button" className="button" disabled={busy} onClick={() => {
        dialog.current?.close();
        approve();
      }}>Approve revision {number} and start</button>
    </dialog>
  </>;
}
