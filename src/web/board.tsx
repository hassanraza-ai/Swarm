import { useRef } from 'react';
import { dependencies, DependencyGraph } from './dependencies.js';
import type { Desk } from './desks.js';

export const columns = [
  ['Pending', ['proposed', 'waiting', 'cancelled', 'publishing']],
  ['Ready', ['ready', 'queued']],
  ['In progress', ['running']],
  ['Blocked', ['failed', 'held', 'paused', 'budget']],
  ['Implemented', ['done']],
] as const;

export function TeamBoard({ desks, role, filter, focus, traceKey, trace, stale }: {
  desks: Desk[];
  role?: string;
  traceKey?: string;
  stale: boolean;
  trace: (key?: string) => void;
  filter: (id: string) => void;
  focus: (id: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  function navigate(key?: string) {
    trace(key);
    heading.current?.focus();
  }
  const owners = desks.filter(desk => desk.cards.length);
  if (!owners.length) return null;
  const selected = owners.find(owner => owner.id === role);
  const cards = (selected ? [selected] : owners).flatMap(owner =>
    owner.cards.map(card => ({ ...card, owner })));
  const all = owners.flatMap(owner => owner.cards);
  const graph = traceKey && dependencies(all, traceKey);
  return <section className="board" aria-label="Team board">
    <header className="section-head">
      <h2 id="team-board-title" ref={heading} tabIndex={-1}>{graph ? 'Dependency graph' : 'Team board'}</h2>
      {graph ? <>
        <label>Trace task
          <select value={graph.center.key} onChange={event => trace(event.target.value)}>
            {all.map(card => <option key={card.key} value={card.key}>{card.task.title} · {card.task.id}</option>)}
          </select>
        </label>
        <button className="button secondary" onClick={() => navigate()}>Back to board</button>
      </> : <label>Assigned role
        <select value={selected?.id ?? ''} onChange={event => filter(event.target.value)}>
          <option value="">All roles</option>
          {owners.map(owner => <option key={owner.id} value={owner.id}>{owner.title}</option>)}
        </select>
      </label>}
    </header>
    {stale && <p role="status">Showing last known task states.</p>}
    {graph ? <DependencyGraph graph={graph} owners={owners} trace={navigate} focus={focus}/> : <div className="lanes">
      {columns.map(([label, states]) => {
        const items = cards.filter(card => states.some(state => card.state === state));
        return <section key={label}>
          <h3>{label} · {items.length}</h3>
          {items.map(({ key, task, state, owner, waiting }) => <article key={task.id}>
            <small>{state}</small>
            <a className="card-title" href={'#task/' + key}>{task.title}</a>
            {waiting.length > 0 && <p>Depends on {waiting.join(', ')}</p>}
            <button className="text-link" onClick={() => focus(owner.id)}>Desk · {owner.title}</button>
            <button className="trace" aria-label={'Trace ' + task.title + ' dependencies'}
              onClick={() => navigate(key)}>Dependencies →</button>
          </article>)}
        </section>;
      })}
    </div>}
  </section>;
}
