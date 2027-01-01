import { useState, type FormEvent } from 'react';
import { meetingRoles, type MeetingChange, type MeetingView } from '../shared/meetings.js';
import type { ProjectView } from '../shared/views.js';
import { api } from './mobile.js';

function Minutes({ meeting: m, current }: { meeting: MeetingView; current: boolean }) {
  const name = (id: string) => m.participants.find(p => p.id === id)?.name;
  const result = m.outcome;
  return <article>
    <h3>#{m.number} · {m.agenda}</h3>
    <p>Expected artifact · {m.artifact}</p>
    <small>Run {m.generation} · {m.state} · {m.rounds.length} of {m.roundLimit} rounds ·
      Reply deadline {new Date(m.deadline).toLocaleString()}</small>
    {m.rounds.map((round, i) => <div key={round.postId} className="meeting-round">
      <strong>Round {i + 1}</strong>{i > 0 && ' · ' + round.prompt}
      {m.participants.map(person => {
        const reply = round.replies.find(r => r.role === person.id);
        return <p key={person.id} className="preserve"><b>{person.name}</b> · {reply
          ? reply.author + ' · ' + reply.text : 'No reply'}</p>;
      })}
    </div>)}
    {result?.type === 'decide' && <div className="preserve">
      <p><b>Decision</b> · {result.decision}</p>
      <p><b>Dissent</b> · {result.dissent}</p>
      <p><b>Evidence</b> · {result.evidence}</p>
      <p><b>Follow-up</b> · {name(result.responsible)} · {current
        ? <a href={'#task/' + m.revisionId + '/' + result.task}>{result.taskTitle}</a> : result.taskTitle}</p>
    </div>}
    {result?.type === 'cancel' && <p>Cancelled · {result.reason}</p>}
    {result && <small>Closed {new Date(result.closedAt).toLocaleString()}</small>}
  </article>;
}

export function Meetings({ view, refresh }: { view: ProjectView; refresh: () => Promise<void> }) {
  const { project, assignments, reviewer } = view;
  const revision = view.revisions.find(r => r.generation === project.generation && r.approved);
  const working = !project.setup.direct?.compare && revision && (project.phase === 'executing' || project.phase === 'blocked');
  const latest = view.meetings?.[0];
  const [archive, setArchive] = useState<MeetingView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [writing, setWriting] = useState<number>();
  if (!latest && !working) return null;
  const m = archive ?? latest;
  const active = m && (m.state === 'open' || m.state === 'expired');
  const changed = writing !== undefined && writing !== m?.version;
  const path = '/projects/' + project.id + '/meetings';
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); setWriting(undefined); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to update meeting.'); }
    finally { setBusy(false); }
  }
  function history(number: number) {
    void run(async () => setArchive(number === latest?.number ? undefined : await api<MeetingView>(path + '/' + number)));
  }
  function submit(type: MeetingChange['type']) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!revision || changed) return;
      const data = new FormData(event.currentTarget);
      const field = (key: string) => String(data.get(key) ?? '');
      const current = { meetingId: m?.id ?? '', version: m?.version ?? 0 };
      const change: MeetingChange = type === 'start'
        ? { type, revisionId: revision.id, previous: latest?.number ?? 0, agenda: field('agenda'),
          artifact: field('artifact'), roles: data.getAll('role').map(String), minutes: Number(field('minutes')),
          rounds: Number(field('rounds')) }
        : type === 'next' ? { type, ...current, prompt: field('prompt') }
        : type === 'cancel' ? { type, ...current, reason: field('reason') }
        : { type, ...current, decision: field('decision'), dissent: field('dissent'), evidence: field('evidence'),
          responsible: field('responsible'), task: field('task') };
      if (change.type === 'start' && (change.roles.length < 1 || change.roles.length > 6)) {
        setError('Invite between one and six roles.');
        return;
      }
      void run(async () => { await api(path, change); await refresh(); });
    };
  }
  return <details className="panel meetings">
    <summary>Project meetings {latest && <span className="status">#{latest.number} · {latest.state}</span>}</summary>
    {latest && latest.number > 1 && m && <div className="inline wrap">
      <button className="button secondary" disabled={busy || m.number <= 1} onClick={() => history(m.number - 1)}>Earlier</button>
      <button className="button secondary" disabled={busy || !archive} onClick={() => history(m.number + 1)}>Later</button>
      {archive && <button className="button secondary" disabled={busy} onClick={() => history(latest.number)}>Latest</button>}
    </div>}
    {m && <Minutes meeting={m} current={m.revisionId === revision?.id}/>}
    {!archive && !active && working && <form className="form" key={revision.id} onSubmit={submit('start')}>
      <h3>Start a meeting</h3>
      <small>Everyone in this project can read the discussion. Invited roles can reply once per round during live assignments.
        Meetings start no extra jobs. Existing time and provider limits still apply.</small>
      <label>Agenda<textarea name="agenda" required maxLength={800}/></label>
      <label>Expected artifact<input name="artifact" required maxLength={240} placeholder="For example, a compatibility report"/></label>
      <fieldset className="choices"><legend>Invite up to six roles</legend>
        {meetingRoles(revision.plan, assignments, reviewer).map(p => <label key={p.id} className="choice">
          <input type="checkbox" name="role" value={p.id}/>{p.name} · {p.id}</label>)}
      </fieldset>
      <div className="form-grid">
        <label>Round limit<input name="rounds" type="number" min={1} max={3} defaultValue={2} required/></label>
        <label>Total minutes<input name="minutes" type="number" min={1} max={60} defaultValue={10} required/></label>
      </div>
      <button className="button" disabled={busy}>Open first round</button>
    </form>}
    {!archive && active && revision && <div key={m.id + '/' + m.rounds.length} onInput={() => setWriting(writing ?? m.version)}>
      {m.state === 'expired' && <p>Time is up. Record a decision or cancel this meeting.</p>}
      {working && m.state === 'open' && m.rounds.length < m.roundLimit && <details>
        <summary>Ask another question</summary>
        <form className="form" onSubmit={submit('next')}>
          <label>Next question<textarea name="prompt" required maxLength={800}/></label>
          <small>Opening a round ends the current one. The deadline stays the same.</small>
          <button className="button secondary" disabled={busy || changed}>Open next round</button>
        </form>
      </details>}
      <details>
        <summary>Record a decision</summary>
        <form className="form" onSubmit={submit('decide')}>
          <label>Decision<textarea name="decision" required maxLength={800}/></label>
          <label>Dissent<textarea name="dissent" required maxLength={800} placeholder="Record objections or state that none were received"/></label>
          <label>Artifact or evidence<textarea name="evidence" required maxLength={800}/></label>
          <label>Follow-up owner<select name="responsible" required defaultValue="">
            <option value="" disabled>Select a participant</option>
            {m.participants.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
          </select></label>
          <label>Follow-up task<select name="task" required defaultValue="">
            <option value="" disabled>Select a task</option>
            {revision.plan.tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select></label>
          <small>This records a commitment. The approved plan and job assignments stay unchanged.</small>
          <button className="button" disabled={busy || changed}>Save and close meeting</button>
        </form>
      </details>
      <details>
        <summary>Cancel meeting</summary>
        <form className="form" onSubmit={submit('cancel')}>
          <label>Reason<input name="reason" required maxLength={800}/></label>
          <button className="button secondary" disabled={busy || changed}>Confirm cancellation</button>
        </form>
      </details>
      {changed && <p role="alert">Review new replies before continuing. <button className="button secondary"
        onClick={() => setWriting(m.version)}>I’ve read the updates</button></p>}
    </div>}
    {error && <p role="alert" className="hall-error">{error}</p>}
  </details>;
}
