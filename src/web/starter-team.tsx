import { useEffect, useRef, useState } from 'react';
import type { Employee } from '../shared/protocol.js';
import { draftTeam, hiringOrder, presets, type Position, type StarterTeam } from '../shared/starter-team.js';
import { api } from './mobile.js';
import './starter-team.css';

function count(draft: StarterTeam) {
  return draft.positions.length === 1 ? '1 employee' : draft.positions.length + ' employees';
}

function RosterEditor({ draft, change, review, back }: {
  draft: StarterTeam; change: (team: StarterTeam) => void; review: () => void; back: () => void;
}) {
  const { positions, reviewer } = draft;
  const order = hiringOrder(draft);
  function update(index: number, patch: Partial<Position>) {
    change({ ...draft, positions: positions.map((person, i) => i === index ? { ...person, ...patch } : person) });
  }
  return <form className="form" onSubmit={event => {
    event.preventDefault();
    if (typeof order !== 'string') review();
  }}>
    <label>Saved team name<input value={draft.name} required pattern=".*\S.*" maxLength={80}
      onChange={event => change({ ...draft, name: event.target.value })}/></label>
    <p>Each row creates a new employee. Edit the suggested names, positions and reporting lines.</p>
    {positions.map((person, index) => <fieldset className="starter-row" key={index}>
      <legend>Employee {index + 1}</legend>
      <label>Name<input value={person.name} required pattern=".*\S.*" maxLength={100}
        onChange={event => update(index, { name: event.target.value })}/></label>
      <label>Position<input value={person.title} required pattern=".*\S.*" maxLength={100}
        onChange={event => update(index, { title: event.target.value })}/></label>
      <label>Reports to<select value={person.manager ?? ''} onChange={event =>
        update(index, { manager: event.target.value === '' ? null : Number(event.target.value) })}>
        <option value="">Owner</option>
        {positions.map((manager, i) => i !== index && <option value={i} key={i}>
          {manager.name || 'Employee ' + (i + 1)}</option>)}
      </select></label>
    </fieldset>)}
    {positions.length > 1 && <label>Suggested reviewer<select value={reviewer ?? ''} onChange={event =>
      change({ ...draft, reviewer: event.target.value === '' ? null : Number(event.target.value) })}>
      <option value="">Choose later</option>
      {positions.map((person, i) => <option key={i} value={i}>{person.name} · {person.title}</option>)}
    </select><small>The reviewer stays separate from the team’s implementers. Confirm review assignments on each project.</small></label>}
    {typeof order === 'string' && <p role="alert" className="error">{order}</p>}
    <div className="starter-actions">
      <button type="button" className="button secondary" onClick={back}>Change preset</button>
      <button className="button" disabled={typeof order === 'string'}>Review team</button>
    </div>
  </form>;
}

export function StarterTeams({ employees, refresh, notify }: {
  employees: Employee[]; refresh: () => Promise<void>; notify: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, change] = useState<StarterTeam>();
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const step = !draft ? 'Choose a team' : review ? 'Review new employees' : 'Customize your team';
  useEffect(() => {
    if (dialog.current?.open) {
      dialog.current.scrollTop = 0;
      heading.current?.focus();
    }
  }, [step]);
  async function save(team: StarterTeam) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/team-templates/start', { ...team, confirm: true });
      const message = 'Hired ' + count(team) + ' and saved “' + team.name.trim() + '”. ';
      try {
        await refresh();
        notify(message + 'Use Saved teams when staffing a managed project.');
      } catch {
        notify(message + 'Refresh to see the new directory.');
      }
      dialog.current?.close();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not save the team. Check the directory before trying again.');
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="button" aria-haspopup="dialog"
      onClick={() => { notify(''); dialog.current?.showModal(); }}>Build a team</button>
    <dialog className="starter-team" ref={dialog} aria-labelledby="starter-heading"
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { change(undefined); setReview(false); setError(''); }}>
      <div className="section-head">
        <div><small>TEAM SETUP · {!draft ? 1 : review ? 3 : 2} OF 3</small>
          <h2 ref={heading} tabIndex={-1} id="starter-heading">{step}</h2></div>
        <button type="button" className="button secondary" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
      {!draft ? <>
        <p>Start with a suggested roster. You can change it before hiring.</p>
        <div className="starter-options">{presets.map(team => <button type="button" key={team.name}
          onClick={() => change(draftTeam(team, employees))}>
          <span><strong>{team.name}</strong><small>{team.purpose}</small></span>
          <span className="starter-count">{count(team)} <b aria-hidden="true">→</b></span>
        </button>)}</div>
      </> : !review ? <RosterEditor draft={draft} change={change} back={() => change(undefined)} review={() => setReview(true)}/> : <>
        <p><strong>{draft.name}</strong> · {count(draft)}</p>
        <ol>{draft.positions.map((person, index) => <li key={index}>
          <div><strong>{person.name}</strong> · {person.title}
            <small>Reports to {person.manager === null ? 'Owner' : draft.positions[person.manager].name}</small></div>
          {index === draft.reviewer && <span className="status">Suggested reviewer</span>}
        </li>)}</ol>
        <p>Hiring adds these employees to the directory and saves the team. Work starts only after project approval.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="starter-actions">
          <button type="button" className="button secondary" disabled={busy}
            onClick={() => { setError(''); setReview(false); }}>Edit team</button>
          <button type="button" className="button" disabled={busy}
            onClick={() => void save(draft)}>{busy ? 'Saving…' : 'Hire ' + count(draft) + ' and save team'}</button>
        </div>
      </>}
    </dialog>
  </>;
}
