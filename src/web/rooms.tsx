import type { Employee, Staffing } from '../shared/protocol.js';
import { useEffect, useRef, useState } from 'react';
import type { ProjectSummary } from '../shared/views.js';

export const sections = ['Town Hall', 'Office', 'Overview', 'Plan', 'Tasks', 'Team', 'Tools', 'Wiki', 'Activity'] as const;
export type RoomState = {
  section: typeof sections[number];
  desk?: string;
  zoomed?: boolean;
  angle?: number;
  filter?: string;
  traceKey?: string;
  staffing?: { revisionId: string; people: Staffing };
  draft: string;
  reply: string | null;
};
export const emptyRoom: RoomState = { section: 'Town Hall', draft: '', reply: null };

const actions = {
  owner_input: { rank: 0, title: 'Answer the lead', section: 'Town Hall' },
  budget: { rank: 1, title: 'Review attempt limit', section: 'Overview' },
  blocked: { rank: 1, title: 'Investigate blocker', section: 'Overview' },
  review: { rank: 2, title: 'Review plan', section: 'Plan' },
} as const;

export function attention(projects: ProjectSummary[]) {
  return projects.flatMap<{ project: ProjectSummary; section: RoomState['section']; rank: number; title: string }>(project => {
    const { phase } = project;
    if (project.budget?.held && phase !== 'blocked') return [{ project, ...actions.budget }];
    if (phase !== 'blocked' && phase !== 'owner_input' && phase !== 'review') return [];
    return [{ project, ...actions[phase], section: project.blocker?.taskKey ? 'Tasks' as const : actions[phase].section }];
  }).sort((a, b) => a.rank - b.rank ||
    (b.project.blocker?.affected ?? 0) - (a.project.blocker?.affected ?? 0) ||
    Date.parse(a.project.updatedAt) - Date.parse(b.project.updatedAt));
}

export function Inbox({ projects, employees, open }: {
  projects: ProjectSummary[]; employees: Employee[];
  open: (id: string, section: RoomState['section'], key?: string) => void;
}) {
  const queue = attention(projects);
  return <section className="inbox panel" aria-labelledby="attention">
    <div className="section-head"><h2 id="attention">Needs your attention</h2><span>{queue.length}</span></div>
    {!queue.length && <p>No pending questions, blockers or plans to review.</p>}
    {queue.map(({ project, title, section }) => {
      const blocker = project.blocker;
      const employee = employees.find(person => person.id === blocker?.employeeId);
      const manager = employees.find(person => person.id === employee?.managerId);
      return <button type="button" key={project.id} onClick={() => open(project.id, section, blocker?.taskKey)}>
        <span className={'inbox-dot ' + project.phase}/><span><strong>{project.name}</strong>
          {!!project.budget?.held && <small>{project.budget.used} of {project.budget.attempts} attempts used</small>}
          {blocker && <small>{blocker.label}{blocker.count > 1 && ' and ' + (blocker.count - 1) + ' more'}
            {employee && ' · ' + employee.name + ' → ' + (manager?.name ?? 'Owner')}
            {blocker.affected > 0 && ' · ' + blocker.affected + ' downstream'}
          </small>}
        </span><span>{title} →</span>
      </button>;
    })}
  </section>;
}

export function RoomPicker({ projects, navigate }: {
  projects: ProjectSummary[]; navigate: (path: string) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const matches = projects.filter(project => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  function show() {
    setQuery('');
    modal.current?.showModal();
    modal.current?.querySelector('input')?.focus();
  }
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        show();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  function go(path: string) {
    modal.current?.close();
    navigate(path);
  }
  return <>
    <button type="button" className="switch-room" onClick={show} aria-haspopup="dialog">
      Switch room <kbd>⌘ / Ctrl K</kbd>
    </button>
    <dialog ref={modal} className="room-picker" aria-labelledby="room-picker-title">
      <div className="section-head"><h2 id="room-picker-title">Switch room</h2>
        <button type="button" onClick={() => modal.current?.close()}>Close</button></div>
      <input type="search" aria-label="Find a project" value={query} placeholder="Find a project"
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && matches.length)
            go('/projects/' + matches[0].id);
        }}/>
      {!query && <button type="button" onClick={() => go('/')}>Headquarters</button>}
      {matches.map(project => <button type="button" key={project.id}
        onClick={() => go('/projects/' + project.id)}>{project.name}</button>)}
      {!matches.length && <p>No matching projects.</p>}
    </dialog>
  </>;
}
