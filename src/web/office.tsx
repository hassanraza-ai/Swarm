import { useOfficeMode } from './office-mode.js';
import { teamWall, WallPanel } from './wall.js';
import type { CardSummary } from '../shared/cards.js';
import type { ProjectSummary } from '../shared/views.js';
import { Component, lazy, Suspense, useEffect, useState, type ComponentProps } from 'react';
import type { Desk } from './desks.js';

type Renderer = typeof import('./scene.js').default;
class SceneBoundary extends Component<ComponentProps<Renderer>, { failed: boolean }> {
  // Retrying remounts this boundary with a fresh lazy import.
  Scene = lazy(() => import('./scene.js'));
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.fail(); }
  render() {
    return this.state.failed ? null : <Suspense fallback={<p role="status">Opening the office…</p>}>
      <this.Scene {...this.props}/>
    </Suspense>;
  }
}

export function Office({ desks, selected, select, tasks, discuss, zoomed, angle, camera, projects, open, notice }: {
  projects: ProjectSummary[]; open: (card: CardSummary) => void; notice: string;
  zoomed: boolean; angle: number; camera: (change: { zoomed?: boolean; angle?: number }) => void;
  desks: Desk[]; selected?: string; select: (id: string, zoomed?: boolean) => void; tasks: () => void; discuss: () => void;
}) {
  const display = useOfficeMode();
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
        <h2>Zone {zone + 1} of {Math.ceil(desks.length / 3)}</h2>
        <div className="inline wrap">
          <button className="button wall-open" aria-haspopup="dialog" onClick={showWall}>
            Team wall {wall.stale ? '· Last known' : wall.counts.Blocked > 0 && <span>{wall.counts.Blocked} blocked</span>}
          </button>
          <button className="button secondary" onClick={tasks}>Team board →</button>
        </div>
      </header>
      <div className="view-controls">
        <div role="group" aria-label="Office view">
          {(['auto', '2d', '3d'] as const).map(mode => <button key={mode}
            aria-pressed={display.mode === mode} onClick={() => display.choose(mode)}>
            {{ auto: 'Auto', '2d': '2D desks', '3d': '3D room' }[mode]}
          </button>)}
        </div>
        {display.failed ? <span role="status">3D is unavailable. Choose 3D room to retry.</span>
          : !display.showScene && display.mode === 'auto' && <span>Saving data and graphics resources</span>}
      </div>
      {display.showScene && <SceneBoundary angle={angle} zoomed={zoomed} desks={visible} selected={active.id}
        select={select} wall={wall} showWall={showWall} fail={display.fail} ready={() => display.setReady(true)}/>}
      {display.ready && <div className="camera-controls" role="group" aria-label="Office camera">
        <button aria-label="Rotate left" disabled={angle === 0} onClick={() => camera({ angle: angle - 1 })}>↶</button>
        <button onClick={() => camera({ zoomed: !zoomed })}>{zoomed ? 'Show room' : 'Focus desk'}</button>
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
      {notice && <p role="status">{notice}</p>}
      {booking && otherRoom && <div className="decision">
        <p>{active.state === 'Booked elsewhere' ? 'Assigned' : 'Last reported'} in <strong>{otherRoom.name}</strong>
          {' · '}{booking.desk === '$reviewer' ? 'Review' : booking.role} · Attempt {booking.attempt}</p>
        <button type="button" className="text-link" onClick={() => open(booking)}>Open {booking.title} →</button>
      </div>}
      {active.current && !booking && active.state !== 'Status unknown' && <p><strong>{active.current.label}</strong> · Attempt {active.current.attempt}</p>}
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
      {active.cards.map(({ key, task, state, waiting, job }) => <details key={task.id}>
        <summary>{task.title} <small>· {['Status unknown', 'Offline'].includes(active.state) ? 'last known: ' : ''}{state}</small></summary>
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
