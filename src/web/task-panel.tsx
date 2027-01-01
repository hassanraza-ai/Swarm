import { phoneLink } from './task-links.js';
import { Transfer } from './transfer.js';
import { native } from './mobile.js';
import { useEffect, useRef, useState } from 'react';
import { roomCards } from '../shared/cards.js';
import type { Assessment, Commit, Employee } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

const taskHash = () => location.hash.startsWith('#task/') ? location.hash.slice(6) : '';

export function TaskPanel({ view, runners, employees, focus, trace, discuss, busy, retry }: {
  view: ProjectView; runners: RunnerView[]; employees: Employee[];
  busy: boolean; retry: (jobId: string, attempt: number) => void;
  trace: (key: string) => void;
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
  const link = !native && location.protocol === 'https:' && card && phoneLink(view.project.id, card.key);
  const attempts = view.jobs.filter(job => job.generation === view.project.generation && job.taskId === card?.task.id);
  const output = attempts.find(job => job.mode === 'implement')?.result as Commit | null;
  const reviews = attempts.filter(job => job.mode === 'review' && job.result);
  const reviewJob = attempts.filter(job => job.mode === 'review').at(-1);
  const revision = view.revisions.find(item => item.generation === view.project.generation);
  const exhausted = card?.job?.mode === 'review' && !!card.job.result;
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
      {link && <p><a href={link}>Open in Swarm HQ on this phone</a></p>}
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
      {card.state === 'budget' && <p>The run has used its available attempts. Close this task to review the limit.</p>}
      {card.job?.error && <p className="error">{card.job.error}</p>}
      {card.job?.status === 'failed' && view.project.phase === 'blocked' && <section>
        <h3>Blocked assignment</h3>
        <p>{card.impact} downstream tasks depend on this work. Independent tasks can continue.</p>
        {exhausted ? <p>Close this task and choose Request revision to change the plan.</p> :
        <button className="button" disabled={busy} onClick={() => {
          if (!card.job) return;
          close();
          retry(card.job.id, card.job.attempt);
        }}>Retry assignment</button>}
      </section>}
      {!native && revision?.approved && !exhausted && card.job?.adapter &&
        (card.job.status === 'queued' || card.job.status === 'failed') &&
        (view.project.phase === 'executing' || view.project.phase === 'blocked') &&
        <Transfer key={[card.job.id, card.job.status, card.job.attempt, card.job.runnerId, card.job.adapter].join('/')}
          project={view.project} busy={busy} review={card.job.mode === 'review'}
          source={{ jobId: card.job.id, revisionId: revision.id, attempt: card.job.attempt, status: card.job.status,
            from: { runnerId: card.job.runnerId, adapter: card.job.adapter } }}/>}
      {output?.sha && <section><h3>Implementation evidence</h3><p>{output.summary}</p><code>{output.sha}</code>
        <ul>{output.checks.map((check, i) => <li key={i}>{check}</li>)}</ul></section>}
      {view.reviewer && <section><h3>Independent review</h3>
        <p>{view.reviewer.name} · {runners.find(item => item.id === (reviewJob?.runnerId ?? view.reviewer?.runnerId))?.name}
          {' · '}{reviewJob?.adapter ?? view.reviewer.adapter}</p>
        {!reviews.length && <p>No verdict yet.</p>}
        {reviews.map(job => {
          const verdict = job.result as Assessment & { sha: string };
          return <article key={job.id}><strong>{verdict.criteria.every(item => item.passed) ? 'Accepted' : 'Changes requested'}</strong>
            <p>{runners.find(item => item.id === job.runnerId)?.name ?? job.runnerId} · {job.adapter}</p>
            <p><code>{verdict.sha}</code></p>
            <ol>{verdict.criteria.map((item, index) => <li key={index}>
              <strong>{item.passed ? 'Pass' : 'Fail'}</strong> · {item.evidence}</li>)}</ol>
          </article>;
        })}
      </section>}
      {receipt?.issue && <p><a target="_blank" rel="noreferrer" href={'https://github.com/' + receipt.repository + '/issues/' + receipt.issue}>
        Issue #{receipt.issue}</a> · {receipt.state}</p>}
      <div className="inline wrap">
        <button className="button" onClick={() => { close(); focus(card.desk); }}>Open desk</button>
        <button className="button secondary" onClick={() => { close(); trace(card.key); }}>Trace dependencies</button>
        <button className="button secondary" onClick={() => { close(); discuss(); }}>Town Hall</button>
      </div>
    </>}
  </dialog>;
}
