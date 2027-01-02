import { useEffect, useRef, useState } from 'react';
import type { EmployeePreview } from '../shared/impact.js';
import type { Employee } from '../shared/protocol.js';
import type { RunnerView } from '../shared/views.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

export function EmployeeQueue({ selected, current, computers, refresh, close }: {
  selected: Employee; current: Employee; computers: RunnerView[]; refresh: () => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<EmployeePreview>();
  const [request, retry] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const path = '/employees/' + selected.id;
  const resume = selected.paused;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const reader = createReader(signal => api<EmployeePreview>(path + '/impact', undefined, signal), setPlan,
      () => setError('Could not load assignments. Refresh the preview to try again.'));
    void reader.refresh();
    return reader.stop;
  }, [path, request]);

  // Keep the action the owner selected, even if another session changes
  // the employee's status while this dialog is open.
  const changed = current.retired || selected.id !== current.id || resume !== current.paused ||
    !!plan && (plan.employeeId !== selected.id || plan.paused !== resume);
  const blocked = saving || changed || !plan || !!error;
  const jobs = plan?.assignments ?? [];
  const active = jobs.filter(job => job.status === 'running').length;
  const rooms = new Set(jobs.map(job => job.projectId)).size;
  const names = new Map(computers.map(pc => [pc.id, pc.name]));

  // An unavailable package must not take away the ability to hold new
  // work. Resuming always requires a fresh preview in this client.
  const canHold = !changed && !saving && !resume && !plan && !!error;
  async function apply(withoutPreview = false) {
    if (withoutPreview) {
      if (!canHold || !window.confirm('Pause new assignments for ' + selected.name + ' (' +
        selected.id.slice(0, 8) + ') in every room without reviewing the queue? Running jobs can finish.')) return;
    } else if (blocked || !plan) return;
    setSaving(true);
    try {
      await api(path + '/manage', { type: 'pause', paused: !resume, preview: withoutPreview ? undefined : plan!.preview });
      dialog.current?.close();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update assignments.');
      void refresh();
    } finally { setSaving(false); }
  }

  return <dialog ref={dialog} className="review-sheet impact" aria-labelledby="employee-queue-title"
    onClose={close} onCancel={event => { if (saving) event.preventDefault(); }}>
    <header className="section-head">
      <h2 id="employee-queue-title">{resume ? 'Resume' : 'Pause'} assignments?</h2>
      <button className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
    </header>
    <strong>{selected.name} · {selected.title} · <code>{selected.id.slice(0, 8)}</code></strong>
    <p>{resume
      ? 'Eligible work may start immediately. Company holds, computer pauses, permissions and budgets still apply.'
      : 'Running jobs can finish. Queued work and future assignments will wait in every room. Cards stay with this employee.'}</p>
    {changed ? <p role="alert">This employee changed. Close and reopen the preview.</p>
      : plan ? <>
        <div className="impact-totals">
          <strong>{rooms} {rooms === 1 ? 'room' : 'rooms'}</strong>
          <span>{active} running</span><span>{jobs.length - active} queued</span>
        </div>
        {!jobs.length && <p>No running or queued assignments.</p>}
        {jobs.map(job => <div className="impact-job" key={job.id}>
          <div>{job.label}
            <small>{job.projectName} · Run {job.generation} · {job.projectId.slice(0, 8)}</small>
            <small>{names.get(job.runnerId) ?? 'Unavailable computer'} · {job.runnerId.slice(0, 8)} · {job.adapter}</small>
            {!!job.transfers && <small>Transfers · {job.transfers}</small>}
          </div>
          <div>{job.status === 'running' ? 'Running' : 'Queued'}
            {job.attempt > 0 && <small>{job.status === 'running' ? 'Attempt' : 'Last attempt'} {job.attempt}</small>}
          </div>
        </div>)}
      </> : !error && <p role="status">Reading assignments…</p>}
    {error && !changed && <p role="alert" className="error">{error}</p>}
    <div className="inline wrap">
      <button className="button" disabled={blocked} onClick={() => void apply()}>
        {resume ? 'Confirm resume' : 'Confirm pause'}
      </button>
      {canHold && <button className="button secondary" onClick={() => void apply(true)}>Pause without preview</button>}
      {!changed && <button className="button secondary" disabled={saving || (!plan && !error)}
        onClick={() => { setPlan(undefined); setError(''); retry(n => n + 1); }}>Refresh preview</button>}
    </div>
  </dialog>;
}
