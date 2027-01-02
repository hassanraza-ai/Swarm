import { useState } from 'react';
import { runOutcomes } from '../shared/outcomes.js';
import type { ProjectView } from '../shared/views.js';
import './outcomes.css';

function rate(value: number, total: number) {
  return total ? Math.round(value / total * 100) + '%' : '—';
}

export function Outcomes({ view }: { view: ProjectView }) {
  const [selected, select] = useState('');
  const approved = view.revisions.filter(revision => revision.approved);
  const revision = approved.find(item => item.id === selected) ?? approved[0];
  if (!revision) return null;
  const report = runOutcomes(revision, view.jobs);
  if (!report) return null;
  const { rows, delivery, reviewed, passed, firstPass, repeated } = report;
  return <section className="panel outcomes" aria-label="Run outcomes">
    <div className="section-head wrap">
      <h2>Run outcomes</h2>
      <select aria-label="Approved run" value={revision.id} onChange={event => select(event.target.value)}>
        {approved.map(item => <option key={item.id} value={item.id}>
          Run {item.generation} · Revision {item.number}{item.generation === view.project.generation ? ' · Current' : ''}
        </option>)}
      </select>
    </div>
    {revision.generation !== view.project.generation && <p>Showing an earlier approved run.</p>}
    <dl>
      <div><dt>Tasks reviewed</dt><dd>{reviewed} / {rows.length}</dd></div>
      <div><dt>Passed review</dt><dd>{passed}</dd></div>
      <div><dt>First pass</dt><dd>{rate(firstPass, reviewed)}</dd></div>
      <div><dt>Reviewed again</dt><dd>{rate(repeated, reviewed)}</dd></div>
    </dl>
    <p>{reviewed ? 'Percentages use tasks with recorded verdicts. Retrying a job alone does not count as another review.'
      : 'No complete review evidence yet. Delivery can proceed without independent review when the owner allows it.'}</p>
    {delivery ? <p className="outcome-delivery"><strong>Verified delivery</strong> · <code>{delivery.sha}</code>
      <small>Checks passed · {delivery.checks.join(' · ')}</small></p>
      : <p className="outcome-delivery">No verified delivery recorded for this run.</p>}
    <details key={revision.id}>
      <summary>Task evidence · {rows.length}</summary>
      {rows.map(({ task, status, decisions }) => <article key={task.id}>
        <div className="section-head wrap"><strong>{task.title}</strong><span className="status">{status}</span></div>
        <small>{task.id} · {task.role}</small>
        {decisions.map((decision, index) => <details key={decision.id}>
          <summary>Review {index + 1} · {decision.passed ? 'Pass' : 'Fail'} · <code>{decision.sha.slice(0, 12)}</code></summary>
          <code>{decision.sha}</code>
          <ol>{decision.criteria.map((item, i) => <li key={i}>
            <strong>{item.passed ? 'Pass' : 'Fail'} · {task.acceptance[i]}</strong>
            <p className="preserve">{item.evidence}</p>
          </li>)}</ol>
        </details>)}
      </article>)}
    </details>
  </section>;
}
