import { useEffect, useState } from 'react';
import type { CardSummary } from '../shared/cards.js';
import type { Employee } from '../shared/protocol.js';
import type { ProjectSummary, RunnerView } from '../shared/views.js';
import { columns } from './board.js';
import { api } from './mobile.js';

export function reportsTo(people: Employee[], managerId: string) {
  const team = new Set([managerId]);
  for (const id of team) {
    for (const person of people) if (person.managerId === id) team.add(person.id);
  }
  return team;
}

export function useCompanyCards(enabled = true) {
  const [cards, setCards] = useState<CardSummary[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) {
      setCards(undefined);
      setError('');
      return;
    }
    let active = true, busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const data = await api<CardSummary[]>('/board');
        if (active) { setCards(data); setError(''); }
      } catch { if (active) setError('Board updates paused. Retrying…'); }
      finally { busy = false; }
    };
    void load();
    const timer = setInterval(load, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [enabled]);
  return { cards, error };
}

export function CompanyBoard({ projects, employees, runners, open, employee, select }: {
  projects: ProjectSummary[]; employees: Employee[]; runners: RunnerView[];
  open: (card: CardSummary) => void; employee: string; select: (id: string) => void;
}) {
  const [project, setProject] = useState('');
  const [includeTeam, setIncludeTeam] = useState(false);
  const { cards, error } = useCompanyCards();
  const team = reportsTo(employees, employee);
  const person = employees.find(item => item.id === employee);
  const filtered = (cards ?? []).filter(card => (!project || card.projectId === project) &&
    (!employee || card.employeeId === employee || (includeTeam && team.has(card.employeeId ?? ''))));
  const busy = new Map(cards?.filter(card => card.employeeId && card.state === 'running').map(card => [card.employeeId, card]));
  const projectName = (id: string) => projects.find(item => item.id === id)?.name ?? 'Project';
  return <>
    <header className="page-title"><div><h1>Company board</h1>
      <p>{person ? person.name + (includeTeam ? ' and reports' : ' · ' + person.title) : 'Current assignments across project rooms'}</p>
    </div></header>
    <section className="panel board-filters">
      <label>Project<select aria-label="Project" value={project} onChange={event => setProject(event.target.value)}>
        <option value="">All projects</option>
        {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Employee<select aria-label="Employee" value={employee} onChange={event => { select(event.target.value); setIncludeTeam(false); }}>
        <option value="">All employees and roles</option>
        {employees.map(item => <option key={item.id} value={item.id}>{item.name} · {item.title}</option>)}
      </select></label>
      {person && team.size > 1 && <label className="choice"><input type="checkbox" checked={includeTeam}
        onChange={event => setIncludeTeam(event.target.checked)}/>Include reports</label>}
      <strong>{filtered.length} tasks</strong>
    </section>
    {error && <p role="alert" className="error">{error}</p>}
    {!cards ? <p>Loading assignments…</p> : !filtered.length ?
      <p className="panel">No tasks in this view. A proposed plan creates cards. Assign employees when reviewing it.</p> :
      <section className="board lanes" aria-label="Company tasks">
        {columns.map(([label, states]) => {
          const items = filtered.filter(card => states.some(state => card.state === state))
            .sort((a, b) => b.impact - a.impact);
          return <section key={label}><h3>{label} · {items.length}</h3>
            {items.map(card => {
              const runner = runners.find(item => item.id === card.runnerId);
              const other = card.employeeId && busy.get(card.employeeId);
              const offline = !runner || runner.revoked || Date.now() - Date.parse(runner.lastSeen) >= 60000;
              return <article key={card.key}>
                <small>{projectName(card.projectId)} · R{card.revision}</small>
                <button className="card-title" onClick={() => open(card)}>{card.title}</button>
                <span className={'card-state ' + card.state}>{card.state}</span>
                <p>{card.employeeName ?? card.role}{card.desk === '$reviewer' && ' · Review'}</p>
                {card.state === 'queued' && other && <p>Waiting for {projectName(other.projectId)} · {other.title}</p>}
                {offline && ['queued', 'running'].includes(card.state) && <p>Computer offline</p>}
                {card.impact > 0 && !['done', 'cancelled'].includes(card.state) &&
                  <small>{card.impact} downstream {card.impact === 1 ? 'task' : 'tasks'}</small>}
              </article>;
            })}
          </section>;
        })}
      </section>}
  </>;
}
