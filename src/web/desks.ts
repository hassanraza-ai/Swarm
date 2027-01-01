import { kept } from '../shared/impact.js';
import { roomCards, type CardSummary } from '../shared/cards.js';
import type { Commit, Employee } from '../shared/protocol.js';
import type { CompanyControl, ProjectView, RunnerView } from '../shared/views.js';

function submittedWork(view: ProjectView, taskId: string) {
  const { generation, repository } = view.project;
  const output = view.jobs.find(job => job.generation === generation && job.taskId === taskId &&
    job.mode === 'implement' && job.status === 'done')?.result as Commit | null;
  if (!output || output.task !== taskId || !/^[0-9a-f]{40}$/.test(output.sha)) return;
  const url = repository === 'local' ? undefined : repository.replace(/\.git$/, '') + '/commit/' + output.sha;
  return { ...output, url };
}

export function desksFor(view: ProjectView, runners: RunnerView[], now = Date.now(), employees: Employee[] = [],
  company: CardSummary[] = [], stale = false, control?: Pick<CompanyControl, 'paused' | 'keep'>) {
  const { project } = view;
  const roomPaused = !!control?.paused && !kept(control, project);
  const revision = view.revisions.find(row => row.generation === project.generation);
  const jobs = view.jobs.filter(row => row.generation === project.generation);
  const all = roomCards(view, employees);
  const bookings = new Map(company.filter(card => card.projectId !== project.id &&
    card.employeeId && card.state === 'running').map(card => [card.employeeId, card]));
  const online = (runner?: RunnerView) => !!runner && !runner.revoked && now - Date.parse(runner.lastSeen) < 60_000;
  const heldComputers = new Set(runners.filter(r => r.control?.paused && !r.revoked).map(r => r.id));
  const initial = project.setup.direct
    ? revision ? [] : [{ id: 'assignee', title: 'Assignee', agent: project.setup.lead }]
    : [{ id: '$lead', title: 'Project lead', agent: project.setup.lead }];
  const roles = [...initial, ...revision?.plan.roles ?? [],
    ...(view.reviewer ? [{ id: '$reviewer', title: 'Reviewer', agent: view.reviewer }] : [])];
  return roles.map(({ id, title, agent }) => {
    const lead = id === '$lead';
    const cards = all.filter(card => card.desk === id);
    const assigned = lead ? jobs.filter(row => ['delegate', 'draft', 'revise'].includes(row.mode))
      : cards.flatMap(card => card.job ? [card.job] : []);
    const current = assigned.find(job => job.status === 'running') ?? assigned.find(job => job.status === 'queued');
    const runner = runners.find(item => item.id === (current?.runnerId ?? agent.runnerId));
    const person = id === '$reviewer' ? view.reviewer : view.assignments?.find(item => item.roleId === id);
    const booking = !stale && person ? bookings.get(person.id) : undefined;
    const otherRunner = booking && runners.find(item => item.id === booking.runnerId);
    // A paused assignment can remain running in the ledger until the lease
    // expires. An assignment in a different room has its own pause scope.
    const paused = roomPaused || (!!runner && heldComputers.has(runner.id));
    const stopping = !stale && (booking
      ? heldComputers.has(booking.runnerId) || (!!control?.paused && !kept(control, { id: booking.projectId, generation: booking.generation }))
      : paused && current?.status === 'running');
    const state = stale ? 'Status unknown'
      : lead && project.phase === 'owner_input' ? 'Needs answer'
      : booking && current?.status === 'running' ? 'Checking assignment'
      : stopping ? 'Stop requested'
      : booking ? online(otherRunner) ? 'Booked elsewhere' : 'Lost contact'
      : paused && current ? roomPaused ? 'Room paused' : 'Computer paused'
      : !online(runner) ? 'Offline'
      : current?.status === 'running' ? current.mode === 'review' ? 'Reviewing' : lead ? 'Planning' : 'Working'
      : assigned.some(job => job.status === 'failed') ? 'Blocked'
      : cards.some(card => card.state === 'budget') ? 'Budget hold'
      : cards.some(card => card.state === 'paused') ? 'Paused'
      : cards.some(card => card.state === 'held') ? 'Held'
      : current ? 'Queued'
      : cards.some(card => card.state === 'waiting') ? 'Waiting'
      : revision && !revision.approved && project.phase === 'review' ? 'Plan review' : 'Idle';
    const submission = state === 'Reviewing' && current?.taskId ? submittedWork(view, current.taskId) : undefined;
    const contact = booking ? otherRunner : runner;
    return { id, booking, contact, submission, paused, roomPaused, heldComputers, stopping, title: person ? person.name + ' · ' + title : title, state, cards, current, runner, adapter: current?.adapter ?? agent.adapter };
  });
}
export type Desk = ReturnType<typeof desksFor>[number];

// Keep the underlying assignment intact. Only the office presentation
// changes when a lease is no longer evidence of live work.
export function officeStatus(desk: Desk, state: Desk['cards'][number]['state'], runnerId: string) {
  if (desk.state === 'Status unknown') return 'Last reported · ' + state;
  const paused = desk.roomPaused || desk.heldComputers.has(runnerId);
  if (state === 'queued' && paused) return desk.roomPaused ? 'Room paused' : 'Computer paused';
  if (state !== 'running') return state;
  if (paused) return 'Stop requested';
  if (desk.state === 'Offline') return 'Lost contact';
  if (desk.state === 'Checking assignment') return 'Checking assignment';
  return state;
}
