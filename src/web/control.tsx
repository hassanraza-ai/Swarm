import { runKey, selectableRuns } from './search.js';
import { useEffect, useRef, useState } from 'react';
import { interrupted, kept, type ControlPreview, type RoomImpact } from '../shared/impact.js';
import type { CompanyControl } from '../shared/views.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

type Controls = { state: CompanyControl; refresh: () => Promise<void> };

export function Room({ room, exempt, companyHold, stopping }: {
  room: RoomImpact; exempt?: boolean; companyHold?: boolean; stopping?: boolean;
}) {
  const { jobs, threads, budget } = room;
  const running = jobs.filter(job => job.status === 'running').length;
  const inFlight = threads.filter(thread => thread.state === 'working').length;
  return <details open={running > 0 || inFlight > 0}>
    <summary>
      {room.name}{exempt && ' · Stays active'}{companyHold && ' · Company hold'}
      <small>Run {room.generation} · {room.id.slice(0, 8)} · {running} {stopping ? 'awaiting stop' : 'running'} · {jobs.length - running} queued
        {!!threads.length && ' · ' + threads.length + ' GitHub'}</small>
    </summary>
    {jobs.some(job => job.adapter) && <p>{budget
      ? 'Agent attempts left · ' + Math.max(0, budget.attempts - budget.used) + ' of ' + budget.attempts + ' · ' + budget.minutes + ' min each'
      : 'No attempt limit on this run'}</p>}
    {jobs.map(job => <div key={job.id} className="impact-job">
      <div>{job.label}<small>{job.employee && job.employee + ' · '}{job.adapter ?? 'Runner'} · PC {job.runnerId.slice(0, 8)}</small></div>
      <div>{stopping && job.status === 'running'
        ? <span className="card-state held">Stop requested</span>
        : <span className={'card-state ' + job.status}>{job.status}</span>}
        {job.attempt > 0 && <small>{job.status === 'running' ? 'Attempt ' + job.attempt : 'Retry pending'}</small>}</div>
    </div>)}
    {threads.map(thread => <div className="impact-job" key={thread.id}>
      <div>GitHub · {thread.task === '$goal' ? 'Project objective' : thread.task}
        {thread.generation !== room.generation && <small>Run {thread.generation}</small>}</div>
      <small>{{ working: 'In progress', queued: 'Queued', reconcile: 'Rechecking' }[thread.state]}</small>
    </div>)}
  </details>;
}

type Action = 'pause' | 'resume';

export function Preview({ state, refresh, close, action, run }: Controls & {
  close: () => void; action: Action; run?: string;
}) {
  const resume = action === 'resume';
  const [choice, choose] = useState(run ?? '');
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
  const options = selectableRuns(plan);
  const selected = options.find(r => runKey(r) === choice);
  const draining = resume && !!plan && interrupted(plan) > 0;
  const review = resume || !!choice;
  const blocked = review && (!plan || !!failure || draining || (!!choice && !selected));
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
      // Only a full pause may proceed without a fresh queue snapshot.
      await api(path, { version, paused: !resume, ...(review && { preview: plan!.preview }),
        ...(selected && { keep: { id: selected.id, generation: selected.generation } }) });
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
      <h2 id="impact-title">{resume ? 'Resume all rooms?' : choice ? 'Pause other rooms?' : 'Pause all rooms?'}</h2>
      <button className="button secondary" disabled={updating} onClick={() => dialog.current?.close()}>Cancel</button>
    </header>
    {!paused && <label>Keep one run active
      <select value={choice} disabled={updating || (!choice && !options.length)} onChange={e => choose(e.target.value)}>
        <option value="">None · Pause every room</option>
        {choice && !selected && <option disabled value={choice}>Run unavailable</option>}
        {options.map(r => <option key={runKey(r)} value={runKey(r)}>{r.name} · Run {r.generation} · {r.id.slice(0, 8)}</option>)}
      </select>
    </label>}
    <p>{resume ? 'Queued jobs and GitHub writes can start immediately. Interrupted agents need another attempt.'
      : choice && !selected ? (plan ? 'Selected run unavailable. Check the project and choose again.' : 'Checking the selected run…')
      : selected ? <>Only <strong>{selected.name} · Run {selected.generation}</strong> may continue, including its GitHub writes.
        Other rooms, new rooms and later runs will pause.</>
      : 'All rooms will pause, including new work.'}</p>
    {!resume && <p>Paused agents will be asked to stop. Uncommitted work can be lost. External requests may still finish.</p>}
    <div className="impact-totals">
      <strong>{counts.active} active</strong><strong>{counts.queued} queued</strong>
      <strong>{counts.publishing} writes in progress</strong>
    </div>
    {draining && <p role="status">Wait for paused leases to expire, then refresh the preview.</p>}
    {failure && <p role="alert" className="error">{failure}</p>}
    {changed && <p role="alert">Company controls changed. Close this preview and check the current state.</p>}
    <div className="inline wrap">
      <button className="button" disabled={updating || !!changed || blocked}
        onClick={() => void change()}>{resume ? 'Resume all rooms' : choice ? 'Pause other rooms' : 'Pause all rooms'}</button>
      <button className="button secondary" disabled={updating || (!plan && !failure)} onClick={reload}>Refresh preview</button>
    </div>
    {!plan && !failure && <p role="status">Checking affected rooms…</p>}
    {plan && !changed && <>
      <h3>Rooms with work · {plan.rooms.length}</h3>
      <small>Snapshot at review time. Dispatch still checks permissions, limits and capacity. Provider charges are unknown.</small>
      {!plan.rooms.length && <p>No pending work.</p>}
      {plan.rooms.map(room => <Room key={room.id} room={room}
        exempt={resume ? kept(plan, room) : selected === room}/>)}
    </>}
  </dialog>;
}

export function DispatchControl({ state, refresh }: Controls) {
  const [action, setAction] = useState<Action>();
  const { active, queued, publishing, paused, keep } = state;
  const draining = paused && !keep && active > 0;
  return <section className={'panel dispatch-control' + (paused ? ' decision' : '')} aria-label="Company controls">
    <header className="section-head">
      <h2>{keep ? 'Selective pause' : paused ? 'Company paused' : 'Company activity'}</h2>
      <div className="inline wrap">
        {(!paused || keep) && <button className="button secondary" aria-haspopup="dialog" onClick={() => setAction('pause')}>
          Pause company
        </button>}
        {paused && <button className="button secondary" aria-haspopup="dialog" onClick={() => setAction('resume')}>
          Resume company
        </button>}
      </div>
    </header>
    {keep && <p>Only <strong>{keep.name} · Run {keep.generation} · {keep.id.slice(0, 8)}</strong> may continue.
      All other runs are paused.</p>}
    <p>{active} active leases · {queued} queued jobs · {publishing} GitHub writes in progress</p>
    {draining && <p role="status">Waiting for leases to expire. This usually takes up to 70 seconds.</p>}
    {paused && !keep && <p>Assignments and new GitHub writes are on hold. Requests already sent may still finish.</p>}
    {action && <Preview state={state} action={action} refresh={refresh} close={() => setAction(undefined)}/>}
  </section>;
}
