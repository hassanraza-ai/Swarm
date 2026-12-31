import { useEffect, useRef, useState } from 'react';
import { roomCards } from '../shared/cards.js';
import type { Commit, Employee } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

const taskHash = () => location.hash.startsWith('#task/') ? location.hash.slice(6) : '';

export function TaskPanel({ view, runners, employees, focus, discuss, busy, retry }: {
  view: ProjectView; runners: RunnerView[]; employees: Employee[];
  busy: boolean; retry: (jobId: string, attempt: number) => void;
  focus: (role: string) => void; discuss: () => void;
}) {
  const [key, setKey] = useState(taskHash);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const sync = () => setKey(taskHash());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  useEffect(() => {
    if (key && !dialog.current?.open) dialog.current?.showModal();
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [key]);
  if (!key) return null;
  const cards = roomCards(view, employees);
  const card = cards.find(item => item.key === key);
  const output = card?.job?.result as Commit | null;
  const receipt = view.threads?.find(item => item.taskId === card?.task.id);
  const person = employees.find(item => item.id === card?.employeeId);
  const manager = employees.find(item => item.id === person?.managerId);
  function close() {
    history.replaceState({}, '', location.pathname + location.search);
    setKey('');
  }
  return <dialog className="review-sheet task-sheet" ref={dialog} aria-labelledby="task-title" onCancel={close}>
    <header className="section-head"><h2 id="task-title">{card?.task.title ?? 'Task unavailable'}</h2>
      <button className="button secondary" onClick={close}>Close</button></header>
    {!card ? <p>This link does not match a task in the current plan. Open Plan to inspect earlier revisions.</p> : <>
      <p>{view.project.name} · Revision {card.revision} · {card.task.id}</p>
      <span className={'card-state ' + card.state}>{card.state}</span>
      <p>{card.employeeName ?? card.role} · {runners.find(item => item.id === card.runnerId)?.name ?? 'Unavailable computer'}
        {card.job?.attempt ? ' · Attempt ' + card.job.attempt : ''}</p>
      {person && <p>Reports to {manager?.name ?? 'Owner'}{person.paused && ' · New assignments paused'}</p>}
      <section><h3>Objective</h3><p>{view.project.setup.objective}</p>
        <h3>Assignment</h3><p className="preserve">{card.task.instructions}</p>
        <h3>Acceptance criteria</h3>
        <ul>{card.task.acceptance.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section>
      {!!card.task.dependsOn.length && <section><h3>Dependencies</h3>
        {cards.filter(dep => card.task.dependsOn.includes(dep.task.id)).map(dep =>
          <p key={dep.key}><a href={'#task/' + dep.key}>{dep.task.title}</a> · {dep.state}</p>)}</section>}
      {card.job?.error && <p className="error">{card.job.error}</p>}
      {card.job?.status === 'failed' && view.project.phase === 'blocked' && <section>
        <h3>Blocked assignment</h3>
        <p>{card.impact} downstream tasks depend on this work. Independent tasks can continue.</p>
        <button className="button" disabled={busy} onClick={() => {
          if (!card.job) return;
          close();
          retry(card.job.id, card.job.attempt);
        }}>Retry assignment</button>
      </section>}
      {output?.sha && <section><h3>Implementation evidence</h3><p>{output.summary}</p><code>{output.sha}</code>
        <ul>{output.checks.map((check, i) => <li key={i}>{check}</li>)}</ul></section>}
      {receipt?.issue && <p><a target="_blank" rel="noreferrer" href={'https://github.com/' + receipt.repository + '/issues/' + receipt.issue}>
        Issue #{receipt.issue}</a> · {receipt.state}</p>}
      <div className="inline wrap">
        <button className="button" onClick={() => { close(); focus(card.task.role); }}>Open desk</button>
        <button className="button secondary" onClick={() => { close(); discuss(); }}>Town Hall</button>
      </div>
    </>}
  </dialog>;
}
