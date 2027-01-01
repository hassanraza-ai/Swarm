import { useLayoutEffect, useRef, useState } from 'react';
import { officeStatus, type Desk } from './desks.js';

type State = Desk['cards'][number]['state'];
const priority: Record<State, number> = {
  failed: 0, budget: 1, paused: 1, held: 2, publishing: 3, running: 4,
  ready: 5, queued: 5, waiting: 6, proposed: 7, done: 8, cancelled: 9,
};
const groups = ['Blocked', 'Active', 'Pending', 'Done', 'Cancelled'] as const;
type Group = typeof groups[number];

function groupFor(state: State): Group {
  if (['failed', 'budget', 'paused', 'held'].includes(state)) return 'Blocked';
  if (state === 'running') return 'Active';
  if (state === 'done') return 'Done';
  if (state === 'cancelled') return 'Cancelled';
  return 'Pending';
}

// Always project the entire revision. The camera only renders one desk zone.
export function teamWall(desks: Desk[]) {
  const items = desks.flatMap((desk, index) => desk.cards.map(card => {
    const status = officeStatus(desk, card.state, card.runnerId);
    const held = status !== card.state && card.state === 'running';
    return { card, owner: desk.title, zone: Math.floor(index / 3) + 1, status,
      group: held ? 'Pending' as const : groupFor(card.state), offline: status === 'Lost contact' };
  })).sort((a, b) => (priority[a.card.state] ?? 10) - (priority[b.card.state] ?? 10) ||
    b.card.impact - a.card.impact || a.card.key.localeCompare(b.card.key));
  const counts = { Blocked: 0, Active: 0, Pending: 0, Done: 0, Cancelled: 0 };
  for (const item of items) counts[item.group]++;
  const stale = desks.some(desk => desk.state === 'Status unknown' || desk.state === 'Checking assignment') || items.some(item => item.offline);
  return { items, counts, stale };
}

export type Wall = ReturnType<typeof teamWall>;

export function WallPanel({ wall, onClose, focus }: {
  wall: Wall; onClose: () => void; focus: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const [group, setGroup] = useState<Group | 'All'>('All');
  const [role, setRole] = useState('');
  const owners = new Map(wall.items.map(item => [item.card.desk, item.owner]));
  const selected = owners.has(role) ? role : '';
  const items = wall.items.filter(item => (!selected || item.card.desk === selected) &&
    (group === 'All' || item.group === group));
  const close = () => { dialog.current?.close(); onClose(); };
  return <dialog ref={dialog} className="review-sheet wall-panel" aria-labelledby="wall-title" onCancel={onClose}>
    <header>
      <div className="section-head">
        <h2 id="wall-title">Team wall</h2>
        <button className="button secondary" onClick={close}>Close</button>
      </div>
      {wall.stale && <p role="status">Last known states · check runner contact before acting.</p>}
      <div className="wall-groups" role="group" aria-label="Project totals">
        <button aria-pressed={group === 'All'} onClick={() => setGroup('All')}>All <b>{wall.items.length}</b></button>
        {groups.map(name => (name !== 'Cancelled' || wall.counts[name] || group === name) ?
          <button key={name} aria-pressed={group === name} onClick={() => setGroup(name)}>
            {name} <b>{wall.counts[name]}</b>
          </button> : null)}
      </div>
      <div className="section-head">
        <label>Desk
          <select value={selected} onChange={event => setRole(event.target.value)}>
            <option value="">All desks</option>
            {[...owners].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
        <small role="status">{items.length} {items.length === 1 ? 'task' : 'tasks'}</small>
      </div>
    </header>
    {!wall.items.length ? <p>Tasks appear when the lead proposes a plan.</p> :
      !items.length ? <p>No tasks match these filters.</p> :
      items.map(({ card, owner, zone, status }) => <article key={card.key}>
        <div className="inline wrap">
          <span className={'card-state ' + (status === card.state ? card.state : 'held')}>{status}</span>
          {card.impact > 0 && <small>{card.impact} downstream {card.impact === 1 ? 'task' : 'tasks'}</small>}
        </div>
        <h3><a href={'#task/' + card.key} onClick={close}>{card.task.title}</a></h3>
        {card.state === 'failed' && card.job?.error && <p className="job-error">{card.job.error}</p>}
        {card.state === 'publishing' && <p>Waiting for GitHub confirmation.</p>}
        {card.waiting.length > 0 && card.state !== 'cancelled' && <p>Depends on {card.waiting.join(', ')}</p>}
        <button className="text-link" onClick={() => { close(); focus(card.desk); }}>
          Zone {zone} · {owner}
        </button>
      </article>)}
  </dialog>;
}
