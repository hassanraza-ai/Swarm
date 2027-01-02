import { useState } from 'react';
import type { Runbook, WikiPage, WikiRecipient, WikiSharing } from '../shared/knowledge.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

function describe(person: WikiRecipient) {
  return person.employee + ' · ' + person.mode + ' · ' + person.task + ' · attempt ' + person.attempt;
}

export function Sharing({ endpoint, generation, pages, book, projectName }: {
  endpoint: string; generation: number; pages: WikiPage[]; book?: Runbook; projectName: string;
}) {
  const [view, setView] = useState<WikiSharing>();
  const [pageKey, choosePage] = useState('');
  const [scope, chooseRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { loaded, stale, refresh } = usePoll(endpoint + '/' + generation, 5000,
    signal => api<WikiSharing>(endpoint, undefined, signal), setView, undefined, 'activity');
  const ready = loaded && !stale && view?.generation === generation;
  const recipients = ready ? view.recipients : [];
  const available = recipients.filter(r => !r.pending?.active && (!book || book.key === 'company' ||
    book.key === 'employee-' + r.employeeId || book.key === r.department));
  const person = available.find(r => r.scope === scope);
  const key = (page: WikiPage) => page.id + '/' + page.revision;
  const page = pages.find(p => key(p) === pageKey);
  async function change(recipient: WikiRecipient, grant?: WikiPage) {
    if (!ready || busy) return;
    if (grant && !confirm('Send the full text and source of “' + grant.title + '” revision ' + grant.revision +
      ' from ' + (book?.name ?? 'this project') + ' to ' + projectName + ' · ' + describe(recipient) + ' on ' + recipient.runner + ' using ' + recipient.adapter + ' (' + recipient.provider +
      ')? The provider may retain this information. You cannot recall it after the assignment starts.')) return;
    setBusy(true);
    try {
      const target = { job: recipient.job, scope: recipient.scope };
      await api(endpoint, grant ? { ...target, action: 'share', runbook: grant.runbook, page: grant.id, revision: grant.revision, confirm: true }
        : { ...target, action: 'revoke' });
      setMessage(grant ? 'Page authorized for the next matching attempt.' : 'Sharing revoked.');
      choosePage('');
      chooseRecipient('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to update sharing.');
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return <section className="panel form" aria-label="Assignment sharing">
    <h3>Share with one assignment</h3>
    {book && <p>Destination · {projectName} · Run {generation}</p>}
    {message && <p role="status">{message}</p>}
    {!ready ? <p role="status">{stale ? 'Could not check sharing. Retrying…' : 'Checking assignments…'}</p> :
      !recipients.length ? <p>Only queued or retryable work with a named employee and an approved provider can receive a page.
        Pause the computer before starting work to allow time to share.</p> : <>
      {recipients.filter(r => r.pending).map(r => {
        const pending = r.pending!;
        const title = pages.find(p => p.runbook === pending.runbook && p.id === pending.id && p.revision === pending.revision)?.title;
        return <div className="stack" key={r.job}>
          <strong>{describe(r)}</strong>
          <span>{pending.active ? 'Pending' : 'No longer valid'} · {title ?? 'Page ' + pending.id} · revision {pending.revision}
            <br/>{r.runner} · {r.adapter} ({r.provider})</span>
          <button className="button secondary" disabled={busy} onClick={() => void change(r)}>Revoke sharing</button>
        </div>;
      })}
      {book && !available.length && <p>No available assignment here matches this runbook.
        Department pages require approval with the current roster. Employee pages require the named employee.</p>}
      {!!available.length && (!pages.length ? <p>Find a verified, unexpired page in the search results to share it.</p> : <>
        <label>Verified page
          <select disabled={busy} value={page ? pageKey : ''} onChange={e => choosePage(e.target.value)}>
            <option value="">Choose from current results</option>
            {pages.map(p => <option key={p.id} value={key(p)}>{p.title} · revision {p.revision} · {p.id.slice(0, 8)}</option>)}
          </select>
        </label>
        {page && <details><summary>Check page text and source</summary>
          <p className="preserve">{page.body}</p><p>Source · {page.source}</p>
          <p>Expires {new Date(page.expiresAt).toLocaleString()}</p></details>}
        <label>Assignment
          <select disabled={busy} value={person ? scope : ''} onChange={e => chooseRecipient(e.target.value)}>
            <option value="">Choose a recipient</option>
            {available.map(r => <option key={r.job} value={r.scope}>{describe(r)}</option>)}
          </select>
        </label>
        {person && <p>{person.label}<br/>Employee · {person.employee} ({person.employeeId})<br/>
          Computer · {person.runner} ({person.runnerId})<br/>Adapter · {person.adapter} ({person.provider})
          {person.submission && <><br/>Review · {person.submission}</>}</p>}
        <p>Share only material this provider may receive. It may retain or repeat the page.
          Access ends at the next claim. Revocation works only before that claim.</p>
        <button className="button" disabled={busy || !page || !person}
          onClick={() => person && page && void change(person, page)}>Share for one attempt</button>
      </>)}
    </>}
  </section>;
}
