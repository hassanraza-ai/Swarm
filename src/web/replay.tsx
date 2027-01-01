import { useEffect, useRef, useState } from 'react';
import type { Checkpoint, HistoryPage } from '../shared/history.js';
import { recoveryLinks } from '../shared/recovery-link.js';
import type { Phase, ProjectView } from '../shared/views.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

type Labels = Record<Phase, string>;

function Snapshot({ state, labels, links }: { state: Checkpoint; labels: Labels; links?: Map<string, string> }) {
  const { phase, revision, base, delivered, jobs } = state;
  return <section aria-label="Recorded state">
    <div className="inline wrap">
      <span className={'status ' + phase}>{labels[phase]}</span>
      {revision && <strong>Revision {revision.number} · {revision.approved ? 'Approved' : 'Unapproved'}</strong>}
    </div>
    {base && <small>Base <code>{base}</code></small>}
    {delivered && <small>Delivery <code>{delivered}</code></small>}
    <h3>Assignments at this point</h3>
    {!jobs.length && <p>No jobs recorded.</p>}
    <ul>{jobs.map(job => <li key={job.id}>
      <div>
        <strong>{job.label}</strong>
        <small>{job.employee && job.employee + ' · '}{job.mode} · {job.adapter ?? 'Runner'} · PC {job.runnerId.slice(0, 8)}</small>
        {links?.has(job.id) && <a href={'#task/' + links.get(job.id)} onClick={event => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            event.currentTarget.closest('dialog')?.close();
          }
        }}>Inspect current failure</a>}
        {job.sha && <small>Commit <code>{job.sha}</code></small>}
      </div>
      <div><span className={'card-state ' + job.status}>{job.status}</span>
        {job.attempt > 0 && <small>Attempt {job.attempt}</small>}</div>
    </li>)}</ul>
  </section>;
}

type ReplayProps = { view: ProjectView; labels: Labels; stale: boolean };

function Timeline({ view, labels, stale }: ReplayProps) {
  const project = view.project.id;
  // Fetch just one page at a time. Save upper bounds, not mutable offsets,
  // so new events cannot shift the slider when revisiting a newer page.
  const [bounds, setBounds] = useState<string[]>([]);
  const [page, setPage] = useState<HistoryPage>();
  const [position, select] = useState(0);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);
  const slider = useRef<HTMLInputElement>(null);
  const showOldest = useRef(false);
  const before = bounds.at(-1);
  useEffect(() => {
    const path = '/projects/' + project + '/history' + (before ? '?before=' + before : '');
    const reader = createReader(signal => api<HistoryPage>(path, undefined, signal),
      data => {
        setPage(data);
        select(showOldest.current ? Math.max(0, data.events.length - 1) : 0);
        showOldest.current = false;
      }, () => setFailed(true));
    void reader.refresh();
    return reader.stop;
  }, [project, before, request]);
  useEffect(() => {
    if (request && page) slider.current?.focus();
  }, [request, page]);
  function jump(next: string[]) {
    setPage(undefined);
    setFailed(false);
    setBounds(next);
    setRequest(value => value + 1);
  }
  if (failed) return <p role="alert">Could not load history.{' '}
    <button className="text-link" onClick={() => jump(bounds)}>Retry</button></p>;
  if (!page) return <p role="status">Loading history…</p>;
  const { events, checkpoints } = page;
  if (!events.length) return <p>No recorded events.</p>;
  const last = events.length - 1;
  const event = events[position];
  const frame = event.frame && checkpoints[event.frame];
  const date = new Date(event.createdAt).toLocaleString();
  function older() {
    if (position < last) return select(position + 1);
    olderPage();
  }
  function olderPage() {
    if (!page?.before) return;
    const anchored = bounds.length ? bounds : [String(BigInt(events[0].id) + 1n)];
    jump([...anchored, page.before]);
  }

  function newer() {
    if (position) return select(position - 1);
    if (bounds.length > 1) {
      showOldest.current = true;
      jump(bounds.slice(0, -1));
    }
  }
  return <>
    <nav aria-label="Project history">
      <button type="button" className="button secondary" onClick={older}
        disabled={position === last && !page.before}>← Earlier</button>
      <label>Event {event.id} · Run {event.generation}
        <input ref={slider} type="range" aria-label="Event in this page" min={0} max={last} value={last-position}
          aria-valuetext={'Event ' + event.id + ' · ' + date} disabled={!last}
          onChange={e => select(last - e.currentTarget.valueAsNumber)}/>
      </label>
      <button type="button" className="button secondary" onClick={newer}
        disabled={!position && bounds.length <= 1}>Later →</button>
    </nav>
    <div className="replay-pages">
      <button className="text-link" disabled={!page.before} onClick={olderPage}>Older page</button>
      <span>{last-position+1} of {events.length} on page</span>
      <button className="text-link" onClick={() => jump([])}>Latest</button>
    </div>
    <div className="replay-message" aria-live="polite">
      <time dateTime={event.createdAt}>{date}</time>
      <p className="preserve">{event.message}</p>
      {event.boundary && event.boundary !== event.id &&
        <small>Saved together with event {event.boundary}. Showing their combined result.</small>}
    </div>
    {frame ? <Snapshot state={frame} labels={labels} links={stale ? undefined : recoveryLinks(view, event.generation, frame)}/> :
      <p>No state was recorded for this event. Only the original message is available.</p>}
  </>;
}

export function Replay(props: ReplayProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button className="button secondary" aria-haspopup="dialog" onClick={() => {
      setOpen(true);
      dialog.current?.showModal();
    }}>Replay history</button>
    <dialog ref={dialog} className="review-sheet replay" aria-labelledby="replay-title" onClose={() => setOpen(false)}>
      <header className="section-head">
        <div><small>Read only</small><h2 id="replay-title">Project replay</h2></div>
        <button className="button secondary" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {open && <Timeline key={props.view.project.id} {...props}/>}
    </dialog>
  </>;
}
