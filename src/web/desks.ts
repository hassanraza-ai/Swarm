import { roomCards } from '../shared/cards.js';
import type { Employee } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

export function desksFor(view: ProjectView, runners: RunnerView[], now = Date.now(), employees: Employee[] = []) {
  const { project } = view;
  const revision = view.revisions.find(row => row.generation === project.generation);
  const jobs = view.jobs.filter(row => row.generation === project.generation);
  const all = roomCards(view, employees);
  const roles = [{ id: '$lead', title: 'Project lead', agent: project.setup.lead }, ...revision?.plan.roles ?? [],
    ...(view.reviewer ? [{ id: '$reviewer', title: 'Reviewer', agent: view.reviewer }] : [])];
  return roles.map(({ id, title, agent }) => {
    const lead = id === '$lead';
    const cards = all.filter(card => card.desk === id);
    const assigned = lead ? jobs.filter(row => ['delegate', 'draft', 'revise'].includes(row.mode))
      : cards.flatMap(card => card.job ? [card.job] : []);
    const current = assigned.find(job => job.status === 'running') ?? assigned.find(job => job.status === 'queued');
    const runner = runners.find(item => item.id === (current?.runnerId ?? agent.runnerId));
    const online = !!runner && !runner.revoked && now - Date.parse(runner.lastSeen) < 60_000;
    const state = lead && project.phase === 'owner_input' ? 'Needs answer'
      : !online ? 'Offline'
      : current?.status === 'running' ? 'Working'
      : assigned.some(job => job.status === 'failed') ? 'Blocked'
      : cards.some(card => card.state === 'budget') ? 'Budget hold'
      : cards.some(card => card.state === 'paused') ? 'Paused'
      : cards.some(card => card.state === 'held') ? 'Held'
      : current ? 'Queued'
      : cards.some(card => card.state === 'waiting') ? 'Waiting'
      : revision && !revision.approved && project.phase === 'review' ? 'Plan review' : 'Idle';
    const person = id === '$reviewer' ? view.reviewer : view.assignments?.find(item => item.roleId === id);
    return { id, title: person ? person.name + ' · ' + title : title, state, cards, current, runner, adapter: current?.adapter ?? agent.adapter };
  });
}
export type Desk = ReturnType<typeof desksFor>[number];
