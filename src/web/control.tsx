import { useState } from 'react';
import type { CompanyControl } from '../shared/views.js';
import { api } from './mobile.js';

export function DispatchControl({ state, refresh }: { state: CompanyControl; refresh: () => Promise<void> }) {
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  const { active, queued, publishing, paused, version } = state;
  const draining = paused && active > 0;
  async function change() {
    const message = paused
      ? 'Resume all rooms? Queued work and GitHub publication can start immediately. Interrupted work uses another attempt.'
      : 'Pause all rooms? Running agents will be asked to stop. Uncommitted work can be lost. External operations already sent may finish.';
    if (!window.confirm(message)) return;
    setUpdating(true);
    setError('');
    try {
      await api('/company/control', { version, paused: !paused });
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update company controls.'); }
    finally { setUpdating(false); }
  }
  return <section className={'panel dispatch-control' + (paused ? ' decision' : '')} aria-label="Company controls">
    <header className="section-head">
      <h2>{paused ? 'Company paused' : 'Company activity'}</h2>
      <button className="button secondary" disabled={updating || draining} onClick={() => void change()}>
        {paused ? 'Resume company' : 'Pause company'}
      </button>
    </header>
    <p>{active} active leases · {queued} queued jobs · {publishing} GitHub writes in progress</p>
    {draining && <p role="status">Waiting for leases to expire. This usually takes up to 70 seconds.</p>}
    {paused && <p>Assignments and new GitHub writes are on hold. Requests already sent may still finish.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
