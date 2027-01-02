import type { CardSummary } from '../shared/cards.js';
import { useCompanyCards } from './company.js';
import { Preview } from './control.js';
import { usePoll } from './poll.js';
import { api } from './mobile.js';
import type { ControlPreview } from '../shared/impact.js';
import { commandText, dispatchCommands, type DispatchCommand, needsRuns, searchRooms } from './search.js';
import type { Employee, OwnerMessage, Staffing } from '../shared/protocol.js';
import { useEffect, useRef, useState } from 'react';
import type { CompanyControl, ProjectSummary } from '../shared/views.js';

export const sections = ['Town Hall', 'Office', 'Overview', 'Plan', 'Tasks', 'Team', 'Tools', 'Wiki', 'Activity'] as const;
export type RoomState = {
  section: typeof sections[number];
  desk?: string;
  zoomed?: boolean;
  angle?: number;
  filter?: string;
  traceKey?: string;
  staffing?: { revisionId: string; people: Staffing; reviewerId?: string | null };
  readThrough?: string | null;
  readingAt?: string;
  draft: string;
  receipt?: OwnerMessage['receipt'];
  reply: string | null;
};
export type RoomUpdate = Partial<RoomState> | ((room: RoomState) => Partial<RoomState>);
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
    <div className="section-head"><h2 id="attention" tabIndex={-1}>Needs your attention</h2><span>{queue.length}</span></div>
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

export function RoomPicker({ projects, navigate, open, stale, control, refresh }: {
  control?: CompanyControl; refresh: () => Promise<void>;
  projects: ProjectSummary[]; navigate: (path: string) => void;
  open: (card: CardSummary) => void; stale: boolean;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [command, review] = useState<DispatchCommand>();
  const [plan, update] = useState<ControlPreview>();
  const text = control && commandText(query);
  const mode = text !== undefined;
  const searching = !mode && !!query.trim();
  const lookup = mode && !stale && control && !control.paused && needsRuns(text);
  const runs = usePoll(lookup ? 'runs/' + control.version : undefined, 10000,
    signal => api<ControlPreview>('/company/control', undefined, signal), update);
  const commands = mode && control && !stale
    ? dispatchCommands(text, control, runs.loaded && !runs.stale ? plan : undefined) : [];
  const checking = lookup && !runs.loaded && !runs.stale;
  const { cards, error, syncing } = useCompanyCards(projects, searching && !stale);
  const { rooms, tasks, total } = searchRooms(projects, error || stale ? [] : cards ?? [], query);
  function show() {
    if (document.querySelector('dialog[open]')) return;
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
  function close() {
    modal.current?.close();
    setQuery('');
  }
  function preview(next: DispatchCommand) {
    close();
    review(next);
  }
  function go(path: string) {
    close();
    navigate(path);
  }
  function choose(card: CardSummary) {
    close();
    open(card);
  }
  return <>
    <button type="button" className="switch-room" onClick={show} aria-haspopup="dialog">
      Switch room <kbd>⌘ / Ctrl K</kbd>
    </button>
    <dialog ref={modal} className="room-picker" aria-labelledby="room-picker-title" onCancel={close}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          // A native search input otherwise consumes Escape to clear its value.
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const choices = [...event.currentTarget.querySelectorAll<HTMLElement>('input, button[data-result]')];
        const index = choices.indexOf(event.target as HTMLElement);
        if (index < 0) return;
        event.preventDefault();
        choices[(index + (event.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length].focus();
      }}>
      <div className="section-head"><h2 id="room-picker-title">Switch room</h2>
        <button type="button" onClick={close}>Close</button></div>
      <input type="search" aria-label="Find a project or task" aria-description="Type > for company commands"
        placeholder="Project, task or > command"
        value={query} maxLength={160} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          if (mode) {
            event.preventDefault();
            if (text && !checking && commands.length === 1) preview(commands[0]);
            return;
          }
          if (!searching) return;
          if (rooms.length) go('/projects/' + rooms[0].id);
          else if (tasks.length) choose(tasks[0].card);
        }}/>
      {mode && <p role="status">{stale ? 'Company controls unavailable. Waiting for updates…'
        : runs.stale ? 'Run list unavailable. Retrying…'
        : checking ? 'Checking active runs…'
        : !commands.length ? 'No matching commands or eligible runs.'
        : 'Choose a command to preview. Use the arrow keys and Enter.'}</p>}
      {commands.map(item => <button data-result type="button" key={item.run ?? item.action}
        onClick={() => preview(item)}>{item.label}<small>{item.detail ?? 'Company controls'} · Preview</small></button>)}
      {!mode && !searching && control && <button data-result type="button" onClick={() => {
        setQuery('> ');
        modal.current?.querySelector('input')?.focus();
      }}>Company commands <kbd>&gt;</kbd></button>}
      {!mode && !searching && <button data-result type="button" onClick={() => go('/')}>Headquarters</button>}
      {!mode && rooms.map(project => <button data-result type="button" key={project.id}
        onClick={() => go('/projects/' + project.id)}>{project.name}</button>)}
      {searching && <p role="status">{stale || error ? 'Task search unavailable. Retrying…'
        : !cards ? 'Finding tasks…' : syncing.size ? 'Updating tasks for changed runs…'
        : !total && !rooms.length ? 'No matching projects or tasks.'
        : total > tasks.length ? 'Showing ' + tasks.length + ' of ' + total + ' tasks. Narrow your search.'
        : total + (total === 1 ? ' task' : ' tasks')}</p>}
      {!mode && tasks.map(({ card, project }) => <button data-result type="button" key={card.projectId + '/' + card.key}
        onClick={() => choose(card)}>
        {card.title}
        <small>{project} · {card.employeeName ?? card.role} · {card.state}</small>
      </button>)}
    </dialog>
    {command && control && <Preview state={control} refresh={refresh} action={command.action} run={command.run}
      close={() => review(undefined)}/>}
  </>;
}
