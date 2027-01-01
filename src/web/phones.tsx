import { useEffect, useState } from 'react';
import { api, connectPhone } from './mobile.js';

export function PhoneLogin({ connected, linked }: { linked: boolean; connected: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <main className="login"><section className="login-card">
    <div className="login-brand"><img width="44" height="44" src="/swarm-192.png" alt=""/><strong>Swarm HQ</strong></div>
    <h1>Connect your phone</h1>
    {linked && <p role="status">Task link received. Pair this phone first, then reopen the link.</p>}
    <p>Sign in to your workspace in a browser. Under Runners, choose Pair a phone. Use only the address and code shown there.</p>
    <form className="form" onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      setBusy(true);
      setError('');
      try {
        await connectPhone(String(fields.get('address')), String(fields.get('name')), String(fields.get('code')));
        connected();
      } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not connect to Swarm.'); }
      finally { setBusy(false); }
    }}>
      <label>Workspace address<input type="url" name="address" required placeholder="https://hq.example.com" autoCapitalize="none"/></label>
      <label>Phone name<input name="name" required maxLength={60} placeholder="My phone"/></label>
      <label>One-time code<input name="code" required maxLength={28} spellCheck={false} autoComplete="off"
        autoCapitalize="characters" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button" disabled={busy}>{busy ? 'Connecting…' : 'Open headquarters'}</button>
    </form>
  </section></main>;
}

type Phone = { id: string; name: string; expiresAt: string };
type Ticket = { code: string; expiresAt: string };

export function Phones() {
  const [phones, setPhones] = useState<Phone[]>([]);
  const [ticket, setTicket] = useState<Ticket>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh() {
    try { setPhones(await api<Phone[]>('/phones')); }
    catch { setError('Could not refresh phone sessions.'); }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!ticket) return;
    const timer = setTimeout(() => setTicket(undefined), Math.max(0, Date.parse(ticket.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [ticket]);
  async function change(phone?: Phone) {
    if (phone && !window.confirm('Revoke access for ' + phone.name + '?')) return;
    setError('');
    setBusy(true);
    try {
      if (!phone) setTicket(await api<Ticket>('/phones/code', {}));
      else {
        await api('/phones/' + phone.id + '/revoke', {});
        await refresh();
      }
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update phone access.'); }
    finally { setBusy(false); }
  }
  return <section className="panel">
    <div className="section-head"><h2>Phone access</h2>
      <button className="button secondary" disabled={busy} onClick={() => void change()}>Pair a phone</button></div>
    <p>Paired phones can read and manage all projects, approve work and hire employees for seven days. Only your browser can manage devices.</p>
    {ticket && <div className="enrollment">
      <p>Enter <strong>{location.origin}</strong> and this private code in Swarm HQ within five minutes. Generating another code cancels this one.</p>
      <div className="inline wrap"><code className="secret">{ticket.code.match(/.{4}/g)?.join('-')}</code>
        <button className="text-link" onClick={() => setTicket(undefined)}>Hide code</button></div></div>}
    {phones.map(phone => <div key={phone.id} className="runner-row"><div><strong>{phone.name}</strong>
      <p>Expires {new Date(phone.expiresAt).toLocaleString()}</p></div>
      <button className="button secondary" disabled={busy} onClick={() => void change(phone)}>Revoke phone</button></div>)}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
