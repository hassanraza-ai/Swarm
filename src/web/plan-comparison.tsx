import { useState } from 'react';
import type { Command, Plan } from '../shared/protocol.js';
import type { ProjectView } from '../shared/views.js';

type Revision = ProjectView['revisions'][number];

export function baselines(revisions: Revision[], current: Revision) {
  const earlier = revisions.filter(row => row.number < current.number).sort((a, b) => b.number - a.number);
  const approved = earlier.find(row => row.approved);
  return { earlier, approved, preferred: approved ?? earlier[0] };
}

// Each argument is a separate string, including empty arguments. Make invisible
// direction overrides visible so they cannot reorder a command in the dialog.
export function commandText({ executable, args }: Command) {
  return [executable, ...args.map(arg => JSON.stringify(arg).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')))].join(' ');
}

type Entry = {
  kind: 'Plan' | 'Team' | 'Role' | 'Task';
  id: string;
  title: string;
  fields: Record<string, string[]>;
};

function entries(plan: Plan): Entry[] {
  return [
    { kind: 'Plan', id: 'checks', title: 'Verification commands', fields: { Commands: plan.checks.map(commandText) } },
    { kind: 'Plan', id: 'order', title: 'Task order', fields: { Sequence: plan.tasks.map(task => task.id) } },
    { kind: 'Plan', id: 'summary', title: 'Plan summary', fields: { Summary: [plan.summary] } },
    ...plan.teams.map(({ id, name, mission }): Entry => ({
      kind: 'Team', id, title: name, fields: { Name: [name], Mission: [mission] },
    })),
    ...plan.roles.map(({ id, title, team, agent }): Entry => ({
      kind: 'Role', id, title, fields: { Title: [title], Team: [team], Computer: [agent.runnerId], Adapter: [agent.adapter] },
    })),
    ...plan.tasks.map(({ id, title, instructions, role, dependsOn, acceptance }): Entry => ({
      kind: 'Task', id, title, fields: {
        Title: [title], Instructions: [instructions], Role: [role], Dependencies: dependsOn, Acceptance: acceptance,
      },
    })),
  ];
}

// Compare identities within each kind. A title can be reused, and the order
// of object keys can differ between PostgreSQL and portable projects.
export function changes(before: Plan, after: Plan) {
  const index = (plan: Plan) => new Map(entries(plan).map(item => [item.kind + '/' + item.id, item]));
  const old = index(before), next = index(after);
  return [...new Set([...next.keys(), ...old.keys()])].flatMap(key => {
    const prior = old.get(key), proposed = next.get(key);
    const { kind, id, title, fields } = (proposed ?? prior)!;
    const edits = Object.keys(fields).flatMap(label => {
      const from = prior?.fields[label], to = proposed?.fields[label];
      return from && to && from.length === to.length && from.every((value, i) => value === to[i])
        ? [] : [{ label, from, to }];
    });
    const action = !prior ? 'Added' : !proposed ? 'Removed' : 'Edited';
    return edits.length ? [{ key, kind, id, title, action, edits }] : [];
  });
}

function Values({ label, values, computer }: {
  label: string; values: string[]; computer: (id: string) => string;
}) {
  if (!values.length) return <>None</>;
  const lines = values.map((value, index) => label === 'Commands' ? <code key={index}>{value}</code>
    : label === 'Computer' ? <span key={index}>{computer(value)} · <code>{value}</code></span>
    : <bdi key={index}>{value}</bdi>);
  if (label === 'Acceptance' || label === 'Commands' || label === 'Sequence') {
    return <ol>{lines.map((line, index) => <li key={index}>{line}</li>)}</ol>;
  }
  return lines.map((line, index) => <div key={index}>{line}</div>);
}

export function PlanComparison({ revisions, revision, computer }: {
  revisions: Revision[]; revision: Revision; computer: (id: string) => string;
}) {
  const { earlier, preferred } = baselines(revisions, revision);
  const [chosen, choose] = useState('');
  const previous = earlier.find(row => row.id === chosen) ?? preferred;
  if (!previous) return null;
  const differences = changes(previous.plan, revision.plan);
  const tasks = differences.filter(change => change.kind === 'Task');
  const count = (action: string) => tasks.filter(task => task.action === action).length;
  return <section className="plan-diff" aria-label="Plan comparison">
    <h3>Changes since {previous.approved ? 'approved revision' : 'unapproved draft'} {previous.number}</h3>
    {earlier.length > 1 && <label>Compare against
      <select value={previous.id} onChange={event => choose(event.target.value)}>
        {earlier.map(row => <option key={row.id} value={row.id}>
          {row.approved ? 'Approved revision' : 'Unapproved draft'} {row.number} · Run {row.generation}
        </option>)}
      </select>
    </label>}
    <p aria-live="polite">{differences.length
      ? `Tasks · ${count('Added')} added · ${count('Edited')} edited · ${count('Removed')} removed`
      : 'No changes to plan content.'}</p>
    <p>Check current staffing, limits and publication settings separately.</p>
    {differences.map(({ key, kind, id, title, action, edits }) =>
      <details key={previous.id + '/' + key} open={key === 'Plan/checks'}>
        <summary>{action} · {kind !== 'Plan' && <>{kind} <code>{id}</code> · </>}<bdi>{title}</bdi></summary>
        {edits.map(({ label, from, to }) => <div className="comparison-field" key={label}>
          <strong>{label}</strong>
          <dl>
            {from && <div><dt>Revision {previous.number}</dt><dd><Values label={label} values={from} computer={computer}/></dd></div>}
            {to && <div className="proposed"><dt>Proposed</dt><dd><Values label={label} values={to} computer={computer}/></dd></div>}
          </dl>
        </div>)}
      </details>)}
  </section>;
}
