import { useEffect, useRef, useState } from 'react';
import type { Employee, Staffing } from '../shared/protocol.js';
import type { TeamPreview, TeamTemplate } from '../shared/teams.js';
import type { ProjectView } from '../shared/views.js';
import { api } from './mobile.js';

const path = '/team-templates';

export function SavedTeams({ view, revision, people, employees, disabled, apply }: {
  view: ProjectView; revision: ProjectView['revisions'][number]; people: Staffing;
  employees: Employee[]; disabled: boolean; apply: (preview: TeamPreview) => void;
}) {
  const [templates, setTemplates] = useState<TeamTemplate[]>([]);
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  const editable = !view.project.setup.direct && view.project.phase === 'review' && !revision.approved;
  const members = [...new Set(revision.approved ? view.assignments?.map(item => item.id) : people.map(item => item.employeeId))];
  const team = templates.find(item => item.id === selected);
  const label = (id: string) => {
    const person = employees.find(item => item.id === id);
    return person ? person.name + ' · ' + person.title + (person.paused ? ' · Paused' : '') : 'Unavailable employee';
  };
  async function run(work: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try { await work(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update saved teams.'); }
    finally { setBusy(false); }
  }
  const refresh = () => run(async () => setTemplates(await api<TeamTemplate[]>(path)));
  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; };
  }, []);
  return <details className="panel">
    <summary>Saved teams</summary>
    <p>Save a name, assigned employees and an optional reviewer for this workspace. Project content, computers, credentials and approvals stay out of the template.</p>
    {members.length > 0 ? <form className="form" key={members.join('/')} onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      void run(async () => {
        const saved = await api<TeamTemplate>(path, { name: data.get('name'), members, reviewerId: data.get('reviewer') || null });
        setTemplates(all => [...all, saved]);
        select(saved.id);
        form.reset();
        setNotice('Saved ' + saved.name + ' for this workspace.');
      });
    }}>
      <strong>{members.map(label).join(', ')}</strong>
      <div className="form-grid">
        <label>Team name<input name="name" required maxLength={80} placeholder="Delivery team"/></label>
        <label>Suggested reviewer<select name="reviewer" defaultValue={view.reviewer?.id ?? ''}>
          <option value="">No suggestion</option>
          {employees.filter(person => !person.paused && !members.includes(person.id)).map(person =>
            <option key={person.id} value={person.id}>{label(person.id)}</option>)}
        </select></label>
      </div>
      <button disabled={busy || disabled} className="button secondary">Save current team</button>
    </form> : <p>Assign employees to plan roles to save a team.</p>}
    <div className="form">
      <label>Workspace teams<select value={team?.id ?? ''} disabled={busy} onChange={event => {
        select(event.target.value); setError(''); setNotice('');
      }}>
        <option value="">Select a team</option>
        {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <button className="text-link" disabled={busy} onClick={() => void refresh()}>Refresh teams</button>
    </div>
    {team && <div key={team.id}>
      <p>{team.members.map(label).join(', ')}</p>
      {team.reviewerId && <p>Suggested reviewer · {label(team.reviewerId)}. Choose a review computer at approval.</p>}
      {editable && <TeamRoles team={team} revision={revision} label={label} disabled={busy || disabled}
        preview={(mapping, unassigned) => void run(async () => {
          const preview = await api<TeamPreview>('/projects/' + view.project.id + '/team-preview',
            { revisionId: revision.id, templateId: team.id, people: mapping,
              ...(unassigned.length ? { unassigned } : {}) });
          if (!active.current || preview.revisionId !== revision.id) return;
          apply(preview);
          setNotice('Draft assignments updated. Check each role and reviewer before approval.');
        })}/>}
      <button className="text-link" disabled={busy || disabled} onClick={() => {
        if (window.confirm('Remove ' + team.name + ' from saved teams? Existing assignments will stay unchanged.')) void run(async () => {
          await api(path + '/' + team.id + '/remove', {});
          setTemplates(all => all.filter(item => item.id !== team.id));
          select('');
          setNotice('Removed the saved team.');
        });
      }}>Remove saved team</button>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}

function TeamRoles({ team, revision, label, disabled, preview }: {
  team: TeamTemplate; revision: ProjectView['revisions'][number]; label: (id: string) => string;
  disabled: boolean; preview: (mapping: Staffing, unassigned: string[]) => void;
}) {
  const [choices, setChoices] = useState(new Map<string, string>());
  const [confirmed, setConfirmed] = useState(false);
  const { roles } = revision.plan;
  const mapping = roles.flatMap(role => {
    const employeeId = choices.get(role.id);
    return employeeId && employeeId !== '-' ? [{ roleId: role.id, employeeId }] : [];
  });
  const unassigned = team.members.filter(id => !mapping.some(item => item.employeeId === id));
  const complete = roles.every(role => choices.get(role.id));
  const ready = complete && mapping.length > 0 && (!unassigned.length || confirmed);
  return <form className="form" onSubmit={event => {
    event.preventDefault();
    if (ready && !disabled) preview(mapping, unassigned);
  }}>
    <p>Assign at least one team member. This replaces draft staffing and clears any unsubmitted GitHub sharing choice.</p>
    {roles.map(role => <label key={role.id}>Assign {role.title}
      <select required disabled={disabled} value={choices.get(role.id) ?? ''} onChange={event => {
        setChoices(new Map(choices).set(role.id, event.target.value));
        setConfirmed(false);
      }}>
        <option value="" disabled>Choose for this role</option>
        <option value="-">Use plan role only</option>
        {team.members.map(id => <option key={id} value={id}>{label(id)}</option>)}
      </select>
    </label>)}
    {complete && !mapping.length && <p role="alert">Choose a team member for at least one role.</p>}
    {complete && mapping.length > 0 && unassigned.length > 0 && <label className="choice">
      <input type="checkbox" required disabled={disabled} checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)}/>
      <span>Leave these employees out of this plan
        <small>{unassigned.map(label).join(', ')}</small>
      </span>
    </label>}
    <button className="button" disabled={disabled || !ready}>Check and fill assignments</button>
  </form>;
}
