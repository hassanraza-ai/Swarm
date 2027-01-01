import { useState } from 'react';
import type { Department } from '../shared/departments.js';
import type { Employee } from '../shared/protocol.js';
import { api, native } from './mobile.js';
import { usePoll } from './poll.js';

export function useDepartments(enabled = true) {
  const [groups, update] = useState<Department[]>([]);
  const poll = usePoll(enabled ? '/departments' : undefined, 10000, signal => api<Department[]>('/departments', undefined, signal), update);
  return { groups, ...poll };
}

export function Departments({ employees, queue, changed }: {
  employees: Employee[]; queue: (id: string) => void; changed: () => void;
}) {
  const { groups, refresh, loaded, stale } = useDepartments();
  const [draft, edit] = useState<Department>();
  const [busy, saving] = useState(false);
  const [error, message] = useState('');
  const name = (id: string) => employees.find(e => e.id === id)?.name ?? 'Unavailable';
  const outdated = !!draft?.id && groups.find(group => group.id === draft.id)?.version !== draft.version;
  async function change(data: object) {
    if (busy || stale) return;
    saving(true);
    message('');
    try {
      await api('/departments', data);
      edit(undefined);
      changed();
      await refresh();
    } catch (err) { message(err instanceof Error ? err.message : 'Could not save the department.'); }
    finally { saving(false); }
  }
  function start(department?: Department) {
    message('');
    edit(department);
  }
  return <section className="panel departments">
    <div className="section-head wrap"><h2>Departments</h2>
      {!native && loaded && !draft && !!employees.length && <button className="button secondary"
        disabled={busy || stale} onClick={() => start({ id: '', version: 0, name: '', director: '', members: [] })}>
        New department</button>}
    </div>
    <p>Group employees across rooms. A shared employee still works on one assignment at a time.</p>
    {stale ? <p role="alert">Department updates paused. Retrying…</p> : !loaded && <p>Loading departments…</p>}
    {draft && <form className="form" onSubmit={event => {
      event.preventDefault();
      const { id, version, ...roster } = draft;
      void change(id ? { type: 'edit', id, version, roster } : { type: 'create', roster });
    }}>
      <label>Department name<input value={draft.name} required maxLength={80}
        onChange={e => edit({ ...draft, name: e.target.value })}/></label>
      <label>Director<select value={draft.director} required onChange={e => {
        const director = e.target.value;
        edit({ ...draft, director, members: [...new Set([...draft.members, director])] });
      }}>
        <option value="" disabled>Select a director</option>
        {employees.map(e => <option key={e.id} value={e.id}>{e.name} · {e.title}</option>)}
      </select></label>
      <fieldset className="choices"><legend>Members including director · {draft.members.length}/100</legend>
        {employees.map(person => <label key={person.id} className="choice">
          <input type="checkbox" checked={draft.members.includes(person.id)} disabled={person.id === draft.director}
            onChange={e => edit({ ...draft, members: e.target.checked
              ? [...draft.members, person.id] : draft.members.filter(id => id !== person.id) })}/>
          {person.name} · {person.title}{person.paused && ' · Paused'}</label>)}
      </fieldset>
      <small>The director coordinates the roster. Reporting lines, approvals and access stay unchanged.</small>
      {outdated && <p role="alert">This roster has changed. Cancel and reopen it to review current membership.</p>}
      <div className="inline wrap">
        <button className="button" disabled={busy || stale || outdated || draft.members.length > 100 || !draft.name.trim()}>
          Save department</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => start()}>Cancel</button>
        {draft.id && <button type="button" className="text-link" disabled={busy || stale || outdated} onClick={() => {
          if (confirm('Archive the department? All employees and project assignments will remain.')) {
            void change({ type: 'archive', id: draft.id, version: draft.version });
          }
        }}>Archive department</button>}
      </div>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
    {groups.map(group => <article key={group.id} className="job">
      <h3>{group.name}</h3>
      <p>Director · {name(group.director)}<br/>{group.members.map(name).join(' · ')}</p>
      <div className="inline wrap">
        <button className="button secondary" onClick={() => queue(group.id)}>Open department board</button>
        {!native && !draft && <button className="text-link" disabled={busy || stale}
          onClick={() => start(group)}>Edit roster</button>}
      </div>
    </article>)}
  </section>;
}
