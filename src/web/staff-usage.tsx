import { useState } from 'react';
import type { StaffUsage, Spend } from '../shared/staff-usage.js';
import { Metrics } from './usage.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

function Totals({ spend }: { spend: Spend }) {
  return <div className="staff-totals">
    <span>{spend.used.toLocaleString()} {spend.used === 1 ? 'attempt' : 'attempts'} · {spend.repeats.toLocaleString()} {spend.repeats === 1 ? 'retry' : 'retries'}</span>
    <Metrics values={spend.metrics} used={spend.used}/>
    {spend.used > 0 && !spend.metrics?.estimateUsd && <small>Cost unknown</small>}
  </div>;
}

function Breakdown() {
  const [report, setReport] = useState<StaffUsage>();
  const path = '/departments/usage';
  const { loaded, stale, refresh } = usePoll(path, 30000, signal => api<StaffUsage>(path, undefined, signal), setReport);
  const [dimension, choose] = useState<'projects' | 'employees' | 'departments'>('departments');
  const [limit, more] = useState(10);
  if (stale) return <p role="alert">Usage unavailable. <button className="text-link" onClick={() => void refresh()}>Retry</button></p>;
  if (!loaded || !report) return <p>Loading recorded usage…</p>;
  if (!report.used) return <p>No attempts recorded.</p>;
  const rows = report[dimension];
  return <>
    <h3>All recorded runs</h3>
    <Totals spend={report}/>
    <p>Includes interrupted attempts and past runs from projects in this workspace. Runs without attempt records are excluded. Estimates cover reporting attempts only. Subscription charges are unknown.</p>
    <label>Group attempts by<select aria-label="Group attempts by" value={dimension}
      onChange={event => { choose(event.target.value as typeof dimension); more(10); }}>
      <option value="projects">Project</option>
      <option value="departments">Department</option>
      <option value="employees">Employee</option>
    </select></label>
    {dimension === 'departments' && <p>Only implementation and review count toward the department chosen at approval. Planning stays unassigned.</p>}
    {rows.slice(0, limit).map(row => <article className="job" key={row.id ?? 'other'}>
      <strong>{row.name}</strong>{row.id && <small> · {row.id.slice(0, 8)}</small>}
      <Totals spend={row}/>
    </article>)}
    {limit < rows.length && <button className="text-link" onClick={() => more(limit + 10)}>Show more</button>}
  </>;
}

export function StaffReport() {
  const [open, setOpen] = useState(false);
  return <details className="panel staff-usage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Staff usage history</summary>
    {open && <Breakdown/>}
  </details>;
}
