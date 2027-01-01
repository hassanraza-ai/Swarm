import type { Desk } from './desks.js';

export const columns = [
  ['Pending', ['proposed', 'waiting', 'cancelled', 'publishing']],
  ['Ready', ['ready', 'queued']],
  ['In progress', ['running']],
  ['Blocked', ['failed', 'held', 'paused', 'budget']],
  ['Implemented', ['done']],
] as const;

export function TeamBoard({ desks, role, filter, focus }: {
  desks: Desk[];
  role?: string;
  filter: (id: string) => void;
  focus: (id: string) => void;
}) {
  const owners = desks.filter(desk => desk.cards.length);
  if (!owners.length) return null;
  const selected = owners.find(owner => owner.id === role);
  const cards = (selected ? [selected] : owners).flatMap(owner =>
    owner.cards.map(card => ({ ...card, owner })));
  return <section className="board" aria-label="Team board">
    <header className="section-head">
      <h2>Team board</h2>
      <label>Assigned role
        <select value={selected?.id ?? ''} onChange={event => filter(event.target.value)}>
          <option value="">All roles</option>
          {owners.map(owner => <option key={owner.id} value={owner.id}>{owner.title}</option>)}
        </select>
      </label>
    </header>
    <div className="lanes">
      {columns.map(([label, states]) => {
        const items = cards.filter(card => states.some(state => card.state === state));
        return <section key={label}>
          <h3>{label} · {items.length}</h3>
          {items.map(({ key, task, state, owner, waiting }) => <article key={task.id}>
            <small>{state}</small>
            <a className="card-title" href={'#task/' + key}>{task.title}</a>
            {waiting.length > 0 && <p>Depends on {waiting.join(', ')}</p>}
            <button className="text-link" onClick={() => focus(owner.id)}>{owner.title} ↗</button>
          </article>)}
        </section>;
      })}
    </div>
  </section>;
}
