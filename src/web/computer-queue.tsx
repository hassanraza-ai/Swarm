import { useEffect, useRef, useState } from 'react';
import type { RunnerPreview } from '../shared/impact.js';
import type { RunnerView } from '../shared/views.js';
import { Room } from './control.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

export function ComputerQueue({ selected, current, refresh, close, revoke }: {
  revoke: boolean;
  selected: RunnerView; current?: RunnerView; refresh: () => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<RunnerPreview>();
  const [request, retry] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const path = '/runners/' + selected.id + '/control';
  const { version, paused } = selected.control ?? { version: 0, paused: false };
  const action = revoke ? 'Revoke computer' : paused ? 'Resume computer' : 'Pause computer';
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const reader = createReader(signal => api<RunnerPreview>(path, undefined, signal), setPlan,
      () => setError('Could not load this computer’s queue. Refresh to try again.'));
    void reader.refresh();
    return reader.stop;
  }, [path, request]);
  // Retain the intended action. A background poll must never turn a pause
  // confirmation into a resume when another owner tab changes the state.
  const changed = !current?.control || current.revoked || current.control.version !== version ||
    current.control.paused !== paused || !!plan && (plan.runnerId !== selected.id ||
      plan.version !== version || plan.paused !== paused);
  const draining = !revoke && paused && !!plan?.active;
  const blocked = saving || changed || !plan || !!error || draining;
  function reload() {
    setPlan(undefined);
    setError('');
    retry(value => value + 1);
    void refresh();
  }
  async function confirm(immediate = false) {
    if (saving || !current || current.revoked) return;
    if (immediate) {
      if (!revoke || !window.confirm('Immediately revoke ' + selected.name + ' (' + selected.id.slice(0, 8) +
        ') across all rooms without checking its queue? This cannot be undone.')) return;
    } else if (blocked || !plan) return;
    setSaving(true);
    try {
      if (revoke) await api('/runners/' + selected.id + '/revoke', immediate ? {} : { preview: plan!.preview });
      else await api(path, { paused: !paused, version, preview: plan!.preview });
      dialog.current?.close();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this computer.');
      void refresh();
    } finally { setSaving(false); }
  }
  return <dialog ref={dialog} className="review-sheet impact" aria-labelledby="queue-title" onClose={close}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <header className="section-head">
      <h2 id="queue-title">{action}?</h2>
      <button className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
    </header>
    <strong>{selected.name} · <code>{selected.id.slice(0, 8)}</code></strong>
    {revoke ? <>
      <p>This removes Swarm access for this computer in every room. It cannot claim work or submit results.
        Jobs may move to other eligible computers or block. Reconnecting requires a new pairing.</p>
      <p>Requests already sent may finish. This does not erase downloaded files or sign the computer out of GitHub
        or model providers. Revoke those credentials separately if the computer is lost.</p>
    </> : <p>{paused
      ? 'Eligible jobs may start immediately. Interrupted work needs a new attempt. Company and employee holds still apply.'
      : 'New assignments will wait. Running jobs will be asked to stop. Uncommitted changes may be lost. Requests already sent may finish.'}</p>}
    <small>Other computers and GitHub updates can continue. Room budgets are shared across computers.</small>
    {changed ? <p role="alert">Computer controls changed. Close this preview and check the current state.</p> : <>
      {error && <p role="alert" className="error">{error}</p>}
      {!plan && !error && <p role="status">Checking assignments…</p>}
      {plan && <>
        <div className="impact-totals">
          <strong>{plan.active} {plan.active === 1 ? 'lease' : 'leases'}</strong>
          <strong>{plan.queued} queued</strong>
          <strong>{plan.rooms.length} {plan.rooms.length === 1 ? 'room' : 'rooms'}</strong>
        </div>
        {draining && <p role="status">Wait for outstanding leases to expire, then refresh the preview. Check the computer to confirm its processes stopped.</p>}
        {!plan.rooms.length && <p>No pending work on this computer.</p>}
        {plan.rooms.map(room => <Room key={request + '/' + room.id} room={room}
          companyHold={room.companyHold} stopping={paused || room.companyHold}/>)}
      </>}
      <div className="inline wrap">
        <button className="button" disabled={blocked} onClick={() => void confirm()}>{action}</button>
        <button className="button secondary" disabled={saving || (!plan && !error)} onClick={reload}>Refresh preview</button>
      </div>
    </>}
    {revoke && current && !current.revoked && <details>
      <summary>Lost computer or unavailable queue?</summary>
      <p>To cut off access now, skip the queue check. This affects any new jobs since the preview.</p>
      <button type="button" className="button secondary" disabled={saving} onClick={() => void confirm(true)}>
        Revoke without queue check
      </button>
    </details>}
  </dialog>;
}
