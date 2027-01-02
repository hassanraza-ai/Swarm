import { Retirement } from './retirement.js';
import { EmployeeQueue } from './employee-queue.js';
import { StarterTeams } from './starter-team.js';
import { StaffReport } from './staff-usage.js';
import { useEffect, useState } from 'react';
import type { RunnerView } from '../shared/views.js';
import { Departments } from './departments.js';
import { Permissions } from './permissions.js';
import { api, native } from './mobile.js';
import type { Employee, Hire, StaffAction } from '../shared/protocol.js';

type Entry = { id: string; action: string; recordedAt: string };

function Employment({ person, employees, refresh, computers, rosterVersion }: {
  computers: RunnerView[]; rosterVersion: number;
  person: Employee; employees: Employee[]; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [retirement, setRetirement] = useState<Employee>();
  const [review, setReview] = useState<Employee>();
  const [entries, setEntries] = useState<Entry[]>();
  const path = '/employees/' + person.id;
  useEffect(() => {
    let active = true;
    void api<Entry[]>(path + '/history').then(events => { if (active) setEntries(events); },
      () => { if (active) setError('Could not read employee history.'); });
    return () => { active = false; };
  }, [path, person.paused, person.retired, person.managerId, revision, rosterVersion]);
  async function change(action: StaffAction) {
    setBusy(true);
    setError('');
    try {
      await api(path + '/manage', action);
      await refresh();
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update this employee.'); }
    finally { setBusy(false); }
  }
  return <div className="employment">
    {person.retired ? <p>Retired · Assignments are off. History stays available.</p> : <>
      <label>Manager for {person.name}
        <select value={person.managerId ?? ''} disabled={busy}
          onChange={event => void change({ type: 'report', managerId: event.target.value || null })}>
          <option value="">Owner</option>
          {employees.filter(other => !other.retired && other.id !== person.id).map(other =>
            <option key={other.id} value={other.id}>{other.name} · {other.title}</option>)}
        </select>
      </label>
      <p>Pausing lets current work finish. New and queued assignments wait across all rooms.</p>
      <button className="button secondary" disabled={busy} aria-haspopup="dialog" onClick={() => setReview(person)}>
        {person.paused ? 'Resume assignments' : 'Pause assignments'}
      </button>
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    {review && <EmployeeQueue selected={review} current={person} computers={computers}
      refresh={refresh} close={() => setReview(undefined)}/>}
    {!native && !person.retired && <Permissions employee={person.id} computers={computers} onSave={() => setRevision(value => value + 1)}/>}
    {!native && <button className="text-link" disabled={busy} aria-haspopup="dialog" onClick={() => setRetirement(person)}>
      {person.retired ? 'Restore employee' : 'Retire employee'}
    </button>}
    {retirement && <Retirement selected={retirement} current={person} refresh={refresh} close={() => setRetirement(undefined)}/>}
    {!!entries?.length && <details><summary>Recent changes</summary>
      {entries.map(entry => <p key={entry.id}>{entry.action} · {new Date(entry.recordedAt).toLocaleString()}</p>)}
    </details>}
  </div>;
}

export function People({ employees, hire, refresh, queue, computers }: {
  computers: RunnerView[];
  employees: Employee[]; hire: (profile: Hire) => Promise<void>; queue: (id: string, department?: string) => void; refresh: () => Promise<void>;
}) {
  const current = employees.filter(person => !person.retired);
  const [notice, notify] = useState('');
  const [rosterVersion, changed] = useState(0);
  const [selected, select] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <>
    <header className="page-title"><div><h1>Employees</h1>
      <p>Hire once, then assign a role in each project’s plan before approval.</p>
    </div>
      {!native && <StarterTeams employees={employees} refresh={refresh} notify={notify}/>}
    </header>
    {notice && <p className="panel delivery" role="status">{notice}</p>}
    <div className="columns">
      <section className="panel">
        <div className="section-head"><h2>Directory</h2><small>{employees.length} employees</small></div>
        {!employees.length && <p>Start with the specialist you need on your next project.</p>}
        {employees.map(employee => {
          const manager = employees.find(person => person.id === employee.managerId);
          return <div key={employee.id} className="directory-row">
            <button className="hall-person" aria-expanded={selected === employee.id}
              onClick={() => select(selected === employee.id ? '' : employee.id)}>
            <span className="hall-avatar" aria-hidden="true">{employee.name.slice(0, 2)}</span>
            <span><strong>{employee.name}</strong><small>{employee.title}{!employee.retired && ' · Reports to ' + (manager?.name ?? 'Owner')}</small></span>
            <small>{employee.retired ? 'Retired' : employee.paused ? 'Paused' : 'Manage'} {selected === employee.id ? '−' : '+'}</small>
            </button>
            {selected === employee.id && <>
              <button className="text-link" onClick={() => queue(employee.id)}>View assignments across rooms →</button>
              <Employment rosterVersion={rosterVersion} computers={computers} person={employee} employees={employees} refresh={refresh}/>
            </>}
          </div>;
        })}
      </section>
      <section className="panel">
        <h2>Hire an employee</h2>
        <p>Assignments use the computer and tools in each approved plan. An employee can work on one implementation at a time.</p>
        <form className="form" onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          setBusy(true);
          setError('');
          try {
            await hire({ name: String(data.get('name')), title: String(data.get('title')),
              managerId: String(data.get('manager')) || null });
            form.reset();
          } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not hire employee'); }
          finally { setBusy(false); }
        }}>
          <label>Name<input name="name" required maxLength={100} placeholder="Atlas"/></label>
          <label>Position<input name="title" required maxLength={100} placeholder="Backend engineer"/></label>
          <label>Reports to<select name="manager"><option value="">Owner</option>
            {current.map(employee => <option key={employee.id} value={employee.id}>{employee.name} · {employee.title}</option>)}
          </select></label>
          {error && <p role="alert">{error}</p>}
          <button className="button" disabled={busy}>Hire employee</button>
        </form>
      </section>
    </div>
    <StaffReport/>
    <Departments employees={current} queue={id => queue('', id)} changed={() => changed(v => v + 1)}/>
  </>;
}
