import { useDepartments } from './departments.js';
import { departmentWork } from '../shared/departments.js';
import { usePoll } from './poll.js';
import { useState } from 'react';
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
  const { stale, loaded } = usePoll(enabled ? '/board' : undefined, 3000,
    signal => api<CardSummary[]>('/board', undefined, signal), setCards);
  return { cards: loaded ? cards : undefined, error: stale ? 'Board updates paused. Retrying…' : '' };
}

export function CompanyBoard({ projects, employees, runners, open, employee, select, department, selectDepartment }: {
  department: string; selectDepartment: (id: string) => void;
  projects: ProjectSummary[]; employees: Employee[]; runners: RunnerView[];
  open: (card: CardSummary) => void; employee: string; select: (id: string) => void;
}) {
  const [project, setProject] = useState('');
  const [includeTeam, setIncludeTeam] = useState(false);
  const { cards, error } = useCompanyCards();
  const { groups, loaded, stale } = useDepartments();
  const group = groups.find(d => d.id === department);
  const visible = new Set(projects.map(p => p.id));
  const accessible = cards?.filter(card => visible.has(card.projectId));
  const workload = group && accessible && !stale && !error ? departmentWork(group, employees, accessible) : undefined;
  const team = reportsTo(employees, employee);
  const person = employees.find(item => item.id === employee);
  const filtered = (department ? workload?.cards ?? [] : accessible ?? []).filter(card => (!project || card.projectId === project) &&
    (!employee || card.employeeId === employee || (includeTeam && team.has(card.employeeId ?? ''))));
  const busy = new Map(accessible?.filter(card => card.employeeId && card.state === 'running').map(card => [card.employeeId, card]));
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
      <label>Department<select aria-label="Department" value={department} onChange={event => {
        selectDepartment(event.target.value);
        select('');
        setIncludeTeam(false);
      }}>
        <option value="">All departments</option>
        {department && !group && <option value={department}>{loaded ? 'Unavailable department' : 'Loading…'}</option>}
        {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Employee<select aria-label="Employee" value={employee} onChange={event => { select(event.target.value); setIncludeTeam(false); }}>
        <option value="">All employees and roles</option>
        {employees.filter(item => !group || group.members.includes(item.id) || item.id === employee).map(item => <option key={item.id} value={item.id}>{item.name} · {item.title}</option>)}
      </select></label>
      {person && team.size > 1 && <label className="choice"><input type="checkbox" checked={includeTeam}
        onChange={event => setIncludeTeam(event.target.checked)}/>Include reports</label>}
      <strong>{filtered.length} {filtered.length === 1 ? 'task' : 'tasks'}</strong>
    </section>
    {department && (stale || (loaded && !group)) && <p role="alert">Department unavailable. Choose another filter.</p>}
    {group && workload && <p className="panel">
      <strong>{group.name}</strong> · Director {employees.find(e => e.id === group.director)?.name ?? 'Unavailable'}
      <br/>Across all rooms · {workload.rooms} with tasks · {group.members.length} members · {workload.active} working
      {' · '}{workload.paused} paused without active work · {workload.waiting} queued behind a busy member
    </p>}
    {error && <p role="alert" className="error">{error}</p>}
    {department && !workload ? (loaded || stale ? null : <p>Loading roster…</p>) : !cards ? <p>Loading assignments…</p> : !filtered.length ?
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
