import { useEffect, useRef, useState } from 'react';
import type { ControlPreview, RoomImpact } from '../shared/impact.js';
import type { CompanyControl } from '../shared/views.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

type Controls = { state: CompanyControl; refresh: () => Promise<void> };

function Room({ room }: { room: RoomImpact }) {
  const { jobs, threads, budget } = room;
  const running = jobs.filter(job => job.status === 'running').length;
  const inFlight = threads.filter(thread => thread.state === 'working').length;
  return <details open={running > 0 || inFlight > 0}>
    <summary>
      {room.name} <small>Run {room.generation} · {running} running · {jobs.length - running} queued
        {!!threads.length && ' · ' + threads.length + ' GitHub'}</small>
    </summary>
    {jobs.some(job => job.adapter) && <p>{budget
      ? 'Agent attempts left · ' + Math.max(0, budget.attempts - budget.used) + ' of ' + budget.attempts + ' · ' + budget.minutes + ' min each'
      : 'No attempt limit on this run'}</p>}
    {jobs.map(job => <div key={job.id} className="impact-job">
      <div>{job.label}<small>{job.employee && job.employee + ' · '}{job.adapter ?? 'Runner'} · PC {job.runnerId.slice(0, 8)}</small></div>
      <div><span className={'card-state ' + job.status}>{job.status}</span>
        {job.attempt > 0 && <small>{job.status === 'running' ? 'Attempt ' + job.attempt : 'Retry pending'}</small>}</div>
    </div>)}
    {threads.map(thread => <div className="impact-job" key={thread.id}>
      <div>GitHub · {thread.task === '$goal' ? 'Project objective' : thread.task}
        {thread.generation !== room.generation && <small>Run {thread.generation}</small>}</div>
      <small>{{ working: 'In progress', queued: 'Queued', reconcile: 'Rechecking' }[thread.state]}</small>
    </div>)}
  </details>;
}

function Preview({ state, refresh, close }: Controls & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<ControlPreview>();
  const [request, setRequest] = useState(0);
  const [failure, setFailure] = useState('');
  const [updating, setUpdating] = useState(false);
  const [{ paused, version }] = useState(state);
  const path = '/company/control';
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const reader = createReader(signal => api<ControlPreview>(path, undefined, signal), setPlan,
      () => setFailure('Could not load the affected work.'));
    void reader.refresh();
    return reader.stop;
  }, [request]);
  const changed = state.version !== version || state.paused !== paused ||
    (plan && (plan.version !== version || plan.paused !== paused));
  const blocked = paused && (!plan || !!failure || !!plan.active || !!state.active);
  function reload() {
    setPlan(undefined);
    setFailure('');
    setRequest(value => value + 1);
    void refresh();
  }
  async function change() {
    if (updating || changed || blocked) return;
    setUpdating(true);
    try {
      // Pausing always covers all rooms, including arrivals after the preview.
      // A queue change must never prevent an emergency stop.
      await api(path, { version, paused: !paused, ...(paused && { preview: plan!.preview }) });
      dialog.current?.close();
      await refresh();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not update company controls.');
    } finally { setUpdating(false); }
  }
  const counts = plan ?? state;
  return <dialog ref={dialog} className="review-sheet impact" aria-labelledby="impact-title" onClose={close}
    onCancel={event => { if (updating) event.preventDefault(); }}>
    <header className="section-head">
      <h2 id="impact-title">{paused ? 'Resume all rooms?' : 'Pause all rooms?'}</h2>
      <button className="button secondary" disabled={updating} onClick={() => dialog.current?.close()}>Cancel</button>
    </header>
    <p>{paused ? 'Queued jobs and GitHub writes can start immediately. Interrupted agents need another attempt.'
      : 'All rooms will pause, including new work. Running agents will be asked to stop. Uncommitted work can be lost. External requests may still finish.'}</p>
    <div className="impact-totals">
      <strong>{counts.active} active</strong><strong>{counts.queued} queued</strong>
      <strong>{counts.publishing} writes in progress</strong>
    </div>
    {paused && !!counts.active && <p role="status">Wait for outstanding leases to expire.</p>}
    {failure && <p role="alert" className="error">{failure}</p>}
    {changed && <p role="alert">Company controls changed. Close this preview and check the current state.</p>}
    <div className="inline wrap">
      <button className="button" disabled={updating || !!changed || blocked}
        onClick={() => void change()}>{paused ? 'Resume all rooms' : 'Pause all rooms'}</button>
      <button className="button secondary" disabled={updating || (!plan && !failure)} onClick={reload}>Refresh preview</button>
    </div>
    {!plan && !failure && <p role="status">Checking affected rooms…</p>}
    {plan && !changed && <>
      <h3>Affected rooms · {plan.rooms.length}</h3>
      <small>Snapshot at review time. Dispatch still checks permissions, limits and capacity. Provider charges are unknown.</small>
      {!plan.rooms.length && <p>No pending work.</p>}
      {plan.rooms.map(room => <Room key={room.id} room={room}/>)}
    </>}
  </dialog>;
}

export function DispatchControl({ state, refresh }: Controls) {
  const [open, setOpen] = useState(false);
  const { active, queued, publishing, paused } = state;
  const draining = paused && active > 0;
  return <section className={'panel dispatch-control' + (paused ? ' decision' : '')} aria-label="Company controls">
    <header className="section-head">
      <h2>{paused ? 'Company paused' : 'Company activity'}</h2>
      <button className="button secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {paused ? 'Resume company' : 'Pause company'}
      </button>
    </header>
    <p>{active} active leases · {queued} queued jobs · {publishing} GitHub writes in progress</p>
    {draining && <p role="status">Waiting for leases to expire. This usually takes up to 70 seconds.</p>}
    {paused && <p>Assignments and new GitHub writes are on hold. Requests already sent may still finish.</p>}
    {open && <Preview state={state} refresh={refresh} close={() => setOpen(false)}/>}
  </section>;
}
