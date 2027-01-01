import { useEffect, useState } from 'react';
import type { EmployeePolicy } from '../shared/employee-policy.js';
import type { RunnerView } from '../shared/views.js';
import { api } from './mobile.js';

export function Permissions({ employee, computers, onSave }: {
  employee: string; computers: RunnerView[]; onSave: () => void;
}) {
  const [policy, setPolicy] = useState<EmployeePolicy>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const path = '/employees/' + employee + '/permissions';
  useEffect(() => {
    let active = true;
    void api<EmployeePolicy>(path).then(value => { if (active) setPolicy(value); },
      () => { if (active) setError('Could not load permissions. Close and reopen the employee to try again.'); });
    return () => { active = false; };
  }, [path]);
  const rules = policy?.rules;
  return <details>
    <summary>Assignment permissions</summary>
    {rules && policy && <form key={policy.version} className="form" onChange={() => setSaved(false)} onSubmit={async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const minutes = String(data.get('minutes')).trim();
      const repositories = String(data.get('repos')).split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      const change: EmployeePolicy = { version: policy.version, rules: {
        implement: data.has('implement'), review: data.has('review'), local: data.has('local'),
        computers: data.has('allComputers') ? null : data.getAll('computer').map(String),
        repositories: data.has('allRepos') ? null : repositories, minutes: minutes ? Number(minutes) : null,
      } };
      setBusy(true);
      setError('');
      try {
        setPolicy(await api<EmployeePolicy>(path, change));
        setSaved(true);
        onSave();
      } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update permissions.'); }
      finally { setBusy(false); }
    }}>
      <fieldset disabled={busy} className="form">
        <legend>Allowed work</legend>
        <label className="choice"><input type="checkbox" name="implement" defaultChecked={rules.implement}/>Implement tasks</label>
        <label className="choice"><input type="checkbox" name="review" defaultChecked={rules.review}/>Review submissions</label>
        <label>Maximum minutes per attempt<input name="minutes" type="number" min={1} max={1440}
          placeholder="Use the project limit" defaultValue={rules.minutes ?? ''}/></label>
        <label className="choice"><input name="local" type="checkbox" defaultChecked={rules.local}/>Local repositories</label>
        <AllowList name="allRepos" label="Any GitHub repository in an approved project" all={rules.repositories === null}>
          <label>Allowed GitHub repositories · one URL per line<textarea name="repos" rows={3}
            defaultValue={rules.repositories?.join('\n')} placeholder="https://github.com/owner/repo"/></label>
          <small>Leave empty to block all GitHub repositories.</small>
        </AllowList>
        <AllowList name="allComputers" label="Any eligible project computer" all={rules.computers === null}>
          {computers.filter(pc => !pc.revoked).map(pc => <label key={pc.id} className="choice">
            <input name="computer" value={pc.id} type="checkbox" defaultChecked={rules.computers?.includes(pc.id)}/>
            {pc.name} · {pc.id.slice(0, 8)}
          </label>)}
          <small>With none selected this employee cannot start work. Saving removes unavailable computers.</small>
        </AllowList>
        <p>Changes apply across rooms to new and queued assignments, including transfers and retries. Running attempts can finish.</p>
        <button type="submit" className="button secondary">Save permissions</button>
      </fieldset>
    </form>}
    {saved && <p role="status">Saved permissions · version {policy?.version}</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

function AllowList({ name, label, all, children }: { name: string; label: string; all: boolean; children: React.ReactNode }) {
  const [any, setAny] = useState(all);
  return <>
    <label className="choice"><input name={name} type="checkbox" checked={any}
      onChange={event => setAny(event.target.checked)}/>{label}</label>
    <div hidden={any}>{children}</div>
  </>;
}
