import { ArrangeRoom } from './arrange.js';
import { palettes, paletteIndex, type Finish, type Placement } from './layout.js';
import { useRef, type ReactNode } from 'react';
import type { ProjectSummary, RunnerView, Phase, CompanyControl } from '../shared/views.js';
import type { CardSummary } from '../shared/cards.js';
import { useCompanyCards } from './company.js';
import { floorRooms, zoneSize } from './lobby.js';
import { useOfficeMode } from './office-mode.js';
import { withSceneFallback, ViewControls } from './renderer.js';

const FloorScene = withSceneFallback(() => import('./floor-scene.js'));

export function Headquarters({ projects, layout, arrange, runners, phases, selected, choose, enter, resume, open, stale, paused, keep, children }: {
  projects: ProjectSummary[]; layout: Placement[];
  arrange: (id: string, target: string, finish?: Finish) => void;
  runners: RunnerView[]; phases: Record<Phase, string>;
  selected: string; choose: (id: string) => void; enter: (id: string) => void; resume: (id: string) => void;
  open: (card: CardSummary) => void; stale: boolean; paused: boolean; keep?: CompanyControl['keep']; children: ReactNode;
}) {
  const display = useOfficeMode();
  const labels = useRef<(HTMLButtonElement | null)[]>([]);
  const { cards, error, syncing } = useCompanyCards(projects);
  const unavailable = stale || !!error;
  const finishes = new Map(layout.map(item => [item.id, item.finish]));
  const rooms = floorRooms(layout.map(item => item.id), projects, unavailable ? undefined : cards, runners, paused, Date.now(), keep);
  if (!rooms.length) return null;
  const active = rooms.find(room => room.project.id === selected) ?? rooms[0];
  const { project, tasks, staffed, done, silent } = active;
  const zone = Math.floor(rooms.indexOf(active) / zoneSize);
  const zones = Math.ceil(rooms.length / zoneSize);
  const visible = rooms.slice(zone * zoneSize, (zone + 1) * zoneSize).map((room, index) => ({
    ...room, palette: paletteIndex(finishes.get(room.project.id), index),
  }));
  const phase = (p: ProjectSummary) => stale ? 'Last known · ' + phases[p.phase] :
    p.budget?.held && p.phase !== 'blocked' ? 'Budget hold' : phases[p.phase];
  return <div className="headquarters">
    <section className="lobby" aria-label="Project rooms">
      <div className="lobby-toolbar">
        <div className="lobby-heading"><h2>Project rooms</h2>
          <ArrangeRoom active={project.id} rooms={rooms.map(({ project: item }) =>
            ({ id: item.id, name: item.name, finish: finishes.get(item.id) }))}
            save={(id, target, finish) => { arrange(id, target, finish); choose(id); }}/>
        </div>
        <ViewControls lobby display={display}/>
      </div>
      <div className={'lobby-map' + (display.ready ? ' mapped' : '')} data-count={visible.length}>
        {display.showScene && <FloorScene rooms={visible} selected={project.id} choose={choose} enter={enter}
          ready={() => display.setReady(true)} fail={display.fail} labels={labels.current} stale={unavailable}/>}
        <nav aria-label="Select a room">
          {visible.map(({ project: item, palette }, i) => <button key={item.id} type="button"
            ref={node => { labels.current[i] = node; }} aria-pressed={project.id === item.id}
            data-custom={!!finishes.get(item.id)} data-finish={palettes[palette].name}
            style={finishes.get(item.id) ? { borderLeftColor: palettes[palette].shades[0] } : undefined}
            title={item.name} onClick={() => choose(item.id)} onDoubleClick={() => enter(item.id)}>
            <strong>{item.name}</strong>
            <span><i data-state={stale ? 'unknown' : item.phase}/>{phase(item)}</span>
          </button>)}
        </nav>
      </div>
      {zones > 1 && <nav className="lobby-zones" aria-label="Room zones">
        <button type="button" disabled={!zone} onClick={() => choose(rooms[(zone-1)*zoneSize].project.id)}
          aria-label="Previous zone">←</button>
        <span role="status">Zone {zone + 1} of {zones}</span>
        <button type="button" disabled={zone+1 === zones} onClick={() => choose(rooms[(zone+1)*zoneSize].project.id)}
          aria-label="Next zone">→</button>
      </nav>}
      <section className="room-summary" aria-label="Selected room">
        <header className="section-head">
          <div>
            <div className="crumb">{phase(project)} · <time dateTime={project.updatedAt}>
              {new Date(project.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </time></div>
            <h2>{project.name}</h2>
            <small>{project.repository === 'local' ? 'Local repository' :
              project.repository.replace('https://github.com/', '').replace(/\.git$/, '')}</small>
          </div>
          <div className="inline wrap">
            <button className="button secondary" onClick={() => resume(project.id)}>Resume project</button>
            <button className="button" onClick={() => enter(project.id)}>Open office →</button>
          </div>
        </header>
        {unavailable ? <p role="status">Room activity unavailable. Retrying…</p>
          : !cards ? <p role="status">Checking assignments…</p>
          : syncing.has(project.id) ? <p role="status">Updating tasks for this run…</p>
          : !tasks.length ? <p>No tasks in this run yet.</p> : <>
            <div className="room-totals">
              <progress max={tasks.length} value={done} aria-label="Completed tasks"/>
              <span>{done} of {tasks.length} done</span>
              <span>{active.onHold ? 'Room paused' : staffed.length + ' active'}</span>
              {silent > 0 && <span>{silent} lost contact</span>}
            </div>
            {tasks.slice(0,3).map(card => <button className="room-task" key={card.key} onClick={() => open(card)}>
              <span>{card.title}<small>{card.employeeName ?? card.role}</small></span>
              <span className={'card-state ' + card.state}>{card.state === 'running' && !staffed.includes(card)
                ? 'Last reported' : card.state}</span>
            </button>)}
          </>}
      </section>
    </section>
    <div className="lobby-side">{children}</div>
  </div>;
}
