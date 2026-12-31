import { useState } from 'react';
import type { Employee, Hire } from '../shared/protocol.js';

export function People({ employees, hire }: { employees: Employee[]; hire: (profile: Hire) => Promise<void> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <>
    <header className="page-title"><div><h1>Employees</h1>
      <p>Hire once, then assign a role in each project’s plan before approval.</p>
    </div></header>
    <div className="columns">
      <section className="panel">
        <div className="section-head"><h2>Directory</h2><small>{employees.length} employees</small></div>
        {!employees.length && <p>Start with the specialist you need on your next project.</p>}
        {employees.map(employee => {
          const manager = employees.find(person => person.id === employee.managerId);
          return <div key={employee.id} className="hall-person">
            <span className="hall-avatar" aria-hidden="true">{employee.name.slice(0, 2)}</span>
            <div><strong>{employee.name}</strong><small>{employee.title} · Reports to {manager?.name ?? 'Owner'}</small></div>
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
            {employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name} · {employee.title}</option>)}
          </select></label>
          {error && <p role="alert">{error}</p>}
          <button className="button" disabled={busy}>Hire employee</button>
        </form>
      </section>
    </div>
  </>;
}
