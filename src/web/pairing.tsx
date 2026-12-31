import { useState, type FormEvent } from 'react';
import type { Registration } from '../shared/protocol.js';

type Request = { id: string; registration: Registration; expiresAt: string };
export function DevicePairing({ api, refresh }: {
  api: <T>(path: string, body: object) => Promise<T>;
  refresh: () => Promise<void>;
}) {
  const [request, setRequest] = useState<Request | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function preview(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    setError('');
    setBusy(true);
    try { setRequest(await api<Request>('/pairings/preview', { code })); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not check pairing code.'); }
    finally { setBusy(false); }
  }
  async function decide(approve: boolean) {
    if (!request) return;
    setError('');
    setBusy(true);
    try {
      await api('/pairings/' + request.id + '/decision', { approve });
      setNotice(approve ? 'Approved. Wait for confirmation on the computer, then start its runner.' : 'Pairing declined.');
      setCode('');
      setRequest(null);
      await refresh();
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Pairing could not be completed.'); }
    finally { setBusy(false); }
  }
  const device = request?.registration;
  return <section className="panel">
    <h2>Pair a computer</h2>
    {!device ? <>
      <p>Run <code>npm run runner -- pair .runner/config.json</code> on the other computer. Only enter a code you requested yourself.</p>
      <form className="form" onSubmit={preview}>
        <label>Pairing code<input required autoComplete="off" maxLength={24} placeholder="XXXX-XXXX-XXXX"
          disabled={busy} value={code} onChange={event => setCode(event.target.value)}/></label>
        <button className="button secondary" disabled={busy || !code.trim()}>Review computer</button>
      </form>
    </> : <>
      <h3>{device.name}</h3>
      <p>{device.slots} job {device.slots === 1 ? 'slot' : 'slots'} · {device.publisher ? 'Can publish branches and pull requests' : 'No publishing role'}</p>
      <ul>{device.adapters.map(adapter => <li key={adapter.name}><strong>{adapter.name}</strong> · {adapter.modes.join(', ')}</li>)}</ul>
      <p>Confirm the machine, tools and code <strong>{code}</strong>. This computer can receive source code and execute tasks for projects it joins.</p>
      <div className="inline wrap">
        <button className="button" disabled={busy} onClick={() => void decide(true)}>Approve computer</button>
        <button className="button secondary" disabled={busy} onClick={() => void decide(false)}>Decline</button>
        <button className="text-link" disabled={busy} onClick={() => { setRequest(null); setError(''); }}>Back</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
