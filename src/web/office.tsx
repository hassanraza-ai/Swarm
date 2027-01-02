import { EmployeeQueue } from './employee-queue.js';
import type { Employee } from '../shared/protocol.js';
import { useOfficeMode } from './office-mode.js';
import { teamWall, WallPanel } from './wall.js';
import type { CardSummary } from '../shared/cards.js';
import type { ProjectSummary, RunnerView } from '../shared/views.js';
import { useEffect, useState } from 'react';
import { officeStatus, type Desk } from './desks.js';
import { ViewControls, withSceneFallback } from './renderer.js';

const SceneBoundary = withSceneFallback(() => import('./scene.js'));

type Directory = { computers: RunnerView[]; refresh: () => Promise<void> };

function DeskEmployee({ staffing, computers, refresh }: Directory & { staffing: NonNullable<Desk['staffing']> }) {
  const [review, setReview] = useState<Employee>();
  const { employee, manager, canManage } = staffing;
  return <section className="desk-employee" aria-label="Employee assignment">
    <strong>{staffing.title} · {staffing.id.slice(0, 8)}</strong>
    {!employee ? <small>Saved assignment · Employee unavailable in this workspace</small>
      : employee.retired ? <small>Retired · Saved assignment</small> : <>
        <small>Reports to {manager}</small>
        {employee.paused && <small>New assignments paused across rooms</small>}
        {canManage && <button className="text-link" aria-haspopup="dialog" onClick={() => setReview(employee)}>
          {employee.paused ? 'Resume assignments' : 'Pause assignments'}
        </button>}
      </>}
    {canManage && review && employee && <EmployeeQueue selected={review} current={employee}
      computers={computers} refresh={refresh} close={() => setReview(undefined)}/>}
  </section>;
}

export function Office({ computers, refresh, desks, selected, select, tasks, discuss, zoomed, angle, camera, projects, open, notice }: Directory & {
  projects: ProjectSummary[]; open: (card: CardSummary) => void; notice: string;
  zoomed: boolean; angle: number; camera: (change: { zoomed?: boolean; angle?: number }) => void;
  desks: Desk[]; selected?: string; select: (id: string, zoomed?: boolean) => void; tasks: () => void; discuss: () => void;
}) {
  const display = useOfficeMode();
  const [wide, showAll] = useState(false);
  const overview = wide && desks.length > 3 && display.showScene && !zoomed;
  const [wallOpen, setWallOpen] = useState(false);
  const wall = teamWall(desks);
  const showWall = () => setWallOpen(true);
  const active = desks.find(desk => desk.id === selected) ?? desks[0];
  const booking = active.booking;
  const { contact, submission } = active;
  const otherRoom = booking && projects.find(project => project.id === booking.projectId);
  const zone = Math.floor(desks.indexOf(active) / 3);
  const visible = desks.slice(zone * 3, zone * 3 + 3);
  useEffect(() => {
    if (!zoomed || !display.ready) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) camera({ zoomed: false });
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [camera, zoomed, display.ready]);
  return <div className="office-layout">
    {wallOpen && <WallPanel wall={wall} onClose={() => setWallOpen(false)} focus={id => select(id, true)}/>}
    <section className="room-stage">
      <header className="section-head">
        <h2>{overview ? 'All desks · ' + desks.length : 'Zone ' + (zone + 1) + ' of ' + Math.ceil(desks.length / 3)}</h2>
        <div className="inline wrap">
          {display.ready && !zoomed && desks.length > 3 && <button className="button secondary" aria-pressed={overview}
            onClick={() => { showAll(!overview); if (zoomed) camera({ zoomed: false }); }}>
            {overview ? 'Show zone' : 'All desks'}</button>}
          <button className="button wall-open" aria-haspopup="dialog" onClick={showWall}>
            Team wall {wall.stale ? '· Last known' : wall.counts.Blocked > 0 && <span>{wall.counts.Blocked} blocked</span>}
          </button>
          <button className="button secondary" onClick={tasks}>Team board →</button>
        </div>
      </header>
      <ViewControls display={display}/>
      {display.showScene && <SceneBoundary overview={overview} angle={angle} zoomed={zoomed} desks={overview ? desks : visible} selected={active.id}
        select={select} wall={wall} showWall={showWall} fail={display.fail} ready={() => display.setReady(true)}/>}
      {display.ready && <div className="camera-controls" role="group" aria-label="Office camera">
        <button aria-label="Rotate left" disabled={angle === 0} onClick={() => camera({ angle: angle - 1 })}>↶</button>
        <button onClick={() => camera({ zoomed: !zoomed })}>{zoomed ? wide && desks.length > 3 ? 'All desks' : 'Show room' : 'Focus desk'}</button>
        <button aria-label="Rotate right" disabled={angle === 2} onClick={() => camera({ angle: angle + 1 })}>↷</button>
      </div>}
      <nav className="desk-picker" aria-label="Project desks">
        {desks.map((desk, index) => <button key={desk.id} aria-pressed={desk.id === active.id}
          onClick={() => select(desk.id)} onDoubleClick={display.ready ? () => select(desk.id, true) : undefined}><small>Desk {index + 1} · {desk.state}</small>{desk.title}</button>)}
      </nav>
    </section>
    <section className="panel desk-panel" aria-label="Personal board">
      <div className="crumb">Desk {desks.indexOf(active) + 1} · {active.state}</div>
      <h2>{active.title}</h2>
      <p>{booking && 'This desk · '}{active.adapter} · {active.runner?.name ?? 'Unavailable computer'}</p>
      {contact && <p className="crumb">
        {booking && contact.name + ' · '}{contact.revoked && 'Revoked · '}Last contact{' '}
        <time dateTime={contact.lastSeen}>{new Date(contact.lastSeen).toLocaleString()}</time>
      </p>}
      {active.staffing && <DeskEmployee key={active.staffing.key + '/' + active.staffing.canManage} staffing={active.staffing}
        computers={computers} refresh={refresh}/>}
      {notice && <p role="status">{notice}</p>}
      {active.stopping && <p role="status">Stop requested. The last update showed a running job. Check the computer to confirm it stopped.</p>}
      {booking && otherRoom && <div className="decision">
        <p>{active.state === 'Booked elsewhere' ? 'Assigned' : 'Last reported'} in <strong>{otherRoom.name}</strong>
          {' · '}{booking.desk === '$reviewer' ? 'Review' : booking.role} · Attempt {booking.attempt}</p>
        <button type="button" className="text-link" onClick={() => open(booking)}>Open {booking.title} →</button>
      </div>}
      {active.current && !booking && active.state !== 'Status unknown' && <p><strong>{active.current.label}</strong>
        {active.current.attempt > 0 && <> · {active.stopping || active.current.status !== 'running' || active.state === 'Offline'
          ? 'Last attempt' : 'Attempt'} {active.current.attempt}</>}</p>}
      {submission && <section className="decision" aria-label="Under review">
        <h3>Submitted changes</h3>
        <p>{submission.summary}</p>
        <code>{submission.sha}</code>
        {submission.url && <p><a href={submission.url} target="_blank" rel="noreferrer">View commit diff on GitHub</a></p>}
        {!!submission.checks.length && <details>
          <summary>Reported checks · {submission.checks.length}</summary>
          <ul>{submission.checks.map((check, i) => <li key={i}>{check}</li>)}</ul>
        </details>}
      </section>}
      <h3>Assignments</h3>
      {!active.cards.length && <p>{active.id === '$lead' ? 'Coordinates planning and decisions in Town Hall.' : 'No assigned tasks.'}</p>}
      {active.cards.map(({ key, task, state, waiting, job, runnerId }) => <details key={task.id}>
        <summary>{task.title} <small>· {officeStatus(active, state, runnerId)}</small></summary>
        <p><a href={'#task/' + key}>Open task details</a></p>
        <p>{task.instructions}</p>
        {waiting.length > 0 && <p>Waiting for {waiting.join(', ')}</p>}
        <ul>{task.acceptance.map((text, i) => <li key={i}>{text}</li>)}</ul>
        {job?.error && <p className="job-error">{job.error}</p>}
      </details>)}
      <button className="button" onClick={discuss}>Open Town Hall</button>
    </section>
  </div>;
}
