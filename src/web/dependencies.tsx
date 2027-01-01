import type { Desk } from './desks.js';

type Card = Desk['cards'][number];

// Follow only unresolved edges for causes. A diamond has one shared cause,
// and recording the first (shortest) path avoids enumerating every route.
export function dependencies(cards: Card[], key: string) {
  const center = cards.find(card => card.key === key);
  if (!center) return;
  const byId = new Map(cards.map(card => [card.task.id, card]));
  const paths = new Map([[center.task.id, [center]]]);
  const causes: Card[][] = [];
  for (const [id, path] of paths) {
    const node = byId.get(id)!;
    if (node !== center && !node.waiting.length) causes.push(path);
    for (const parent of node.waiting) {
      const prerequisite = byId.get(parent);
      if (prerequisite && !paths.has(parent)) paths.set(parent, [prerequisite, ...path]);
    }
  }
  const before = cards.filter(card => center.task.dependsOn.includes(card.task.id));
  const after = cards.filter(card => card.task.dependsOn.includes(center.task.id));
  return { center, before, after, causes };
}

export function DependencyGraph({ graph, owners, trace, focus }: {
  graph: NonNullable<ReturnType<typeof dependencies>>;
  owners: Desk[];
  trace: (key: string) => void;
  focus: (id: string) => void;
}) {
  const { center, before, after, causes } = graph;
  const owner = (card: Card) => owners.find(desk => desk.id === card.desk)?.title ?? card.role;
  function adjacent(title: string, cards: Card[]) {
    return <section aria-label={title}>
      <h3>{title} · {cards.length}</h3>
      {cards.length === 0 && <p className="muted">None</p>}
      <div className="graph-neighbors">{cards.map(card => <button key={card.key} className="graph-node" onClick={() => trace(card.key)}>
        <span className={'card-state ' + card.state}>{card.state}</span>
        <strong>{card.task.title}</strong><small>{owner(card)} · {card.task.id}</small>
      </button>)}</div>
    </section>;
  }
  return <div className="dependency-graph">
    <div className="graph-edges">
      {adjacent('Prerequisites', before)}
      <article className="graph-node" aria-label="Selected task">
        <span className={'card-state ' + center.state}>{center.state}</span>
        <h3><a href={'#task/' + center.key}>{center.task.title}</a></h3>
        <small>Revision {center.revision} · {center.task.id}</small>
        <p>{center.impact} downstream {center.impact === 1 ? 'task' : 'tasks'} in total</p>
        <button className="text-link" onClick={() => focus(center.desk)}>Open desk · {owner(center)}</button>
      </article>
      {adjacent('Direct dependants', after)}
    </div>
    {causes.length > 0 && center.state !== 'cancelled' && center.state !== 'proposed' && <section>
      <h3>Unresolved paths · {causes.length}</h3>
      <p className="muted">One shortest route from each unfinished starting task. Select a step to trace it.</p>
      {causes.map(path => <div className="graph-path" key={path[0].key}>
        <span className={'card-state ' + path[0].state}>{path[0].state}</span>
        {path.map(card => card === center ? <strong key={card.key}>{card.task.title}</strong> :
          <span key={card.key}><button className="text-link" onClick={() => trace(card.key)}>{card.task.title}</button> →</span>)}
      </div>)}
    </section>}
  </div>;
}
