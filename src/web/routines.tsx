import { useState } from 'react';
import type { RoutineView } from '../shared/routines.js';
import type { ProjectView } from '../shared/views.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

const format = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const states = {
  finished: 'All scheduled proposals have started.',
  stopped: 'Future proposals are off.',
  changed: 'The run changed or was cancelled. Future proposals are off.',
  unavailable: 'The assignment is no longer available. Check permissions and computers before scheduling again.',
};

export function Routines({ project, offline }: { project: ProjectView['project']; offline: boolean }) {
  const endpoint = '/projects/' + project.id + '/routine';
  const [view, receive] = useState<RoutineView>();
  const { loaded, stale, refresh } = usePoll(endpoint, 15000,
    signal => api<RoutineView>(endpoint, undefined, signal), receive);
  const [date, setDate] = useState('');
  const [days, setDays] = useState(7);
  const [count, setCount] = useState('4');
  const [message, say] = useState('');
  const [busy, wait] = useState(false);
  const locked = busy || offline || stale || !loaded || view?.generation !== project.generation;
  const routine = view?.routine;
  const next = Date.parse(date + 'Z');
  const limits = project.setup.limits;

  async function change(action: 'schedule' | 'stop') {
    if (locked) return;
    wait(true);
    say('');
    try {
      const command = { generation: project.generation, version: routine?.version ?? null, action };
      await api(endpoint, action === 'stop' ? command : { ...command, confirm: true,
        due: new Date(next).toISOString(), days, remaining: Number(count) });
      setDate('');
    } catch (error) {
      say(error instanceof Error ? error.message : 'Schedule change could not be confirmed.');
    } finally {
      await refresh();
      wait(false);
    }
  }

  return <section className="panel stack" aria-label="Recurring work">
    <h2>Recurring work</h2>
    <p>Each repeat checks the repository and prepares a new proposal for this direct assignment.
      You must approve each proposal before an agent starts work. Previous approvals and reviewers do not carry over.</p>
    {stale && <p role="alert">Schedule unavailable. Retrying…</p>}
    {message && <p role="alert">{message}</p>}
    {loaded && routine?.state === 'active' ? <>
      <strong>{routine.days === 1 ? 'Daily' : 'Weekly'} · {routine.remaining} remaining</strong>
      <p>Next due <time dateTime={routine.due}>{format(routine.due)}</time> ({routine.due.slice(0, 16).replace('T', ' ')} UTC).</p>
      {!view?.eligible && <p>Waiting for this run to finish. Apply any verified local branch before the next proposal.</p>}
      <p>Pauses delay proposals. A cancellation or manual revision ends the schedule. Stopping future proposals leaves the current run unchanged.</p>
      <button className="button secondary" disabled={locked} onClick={() => void change('stop')}>Stop future proposals</button>
    </> : loaded && <>
      {routine && routine.state !== 'active' && <p role="status">{states[routine.state]}</p>}
      {view?.eligible && limits ? <form className="form" onSubmit={event => {
        event.preventDefault();
        void change('schedule');
      }}>
        <label>First proposal (UTC)<input type="datetime-local" value={date} required
          onChange={event => setDate(event.target.value)}/></label>
        <label>Repeat<select value={days} onChange={event => setDays(Number(event.target.value))}>
          <option value="1">Daily</option><option value="7">Weekly</option>
        </select></label>
        <label>Number of proposals<input type="number" required min={1} max={30} value={count}
          onChange={event => setCount(event.target.value)}/></label>
        <p>Each run starts with a limit of {limits.attempts} attempts and {limits.minutes} minutes per attempt.
          The workspace must be running. Missed dates produce one catch-up proposal.</p>
        {Number.isFinite(next) && <p>First proposal in your time zone · {format(new Date(next).toISOString())}</p>}
        <button className="button" disabled={locked || !Number.isFinite(next)}>Schedule proposals</button>
      </form> : <p>Finish a direct assignment and apply any verified local branch to schedule repeats.</p>}
    </>}
  </section>;
}
