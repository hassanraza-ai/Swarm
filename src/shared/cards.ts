import type { Employee, Plan } from './protocol.js';
import type { JobView, Phase, ProjectView, ThreadView } from './views.js';

type Revision = Pick<ProjectView['revisions'][number], 'plan' | 'number' | 'id' | 'approved'>;
type Work = Pick<JobView, 'mode' | 'status' | 'taskId' | 'runnerId' | 'attempt'>;
type Receipt = Pick<ThreadView, 'taskId' | 'state'>;

export function taskCards<J extends Work>(projectId: string, phase: Phase, revision: Revision,
  jobs: J[], assignments: ProjectView['assignments'], threads: Receipt[] = [], employees: Employee[] = [],
  reviewer?: { id: string; name: string }, limited = false) {
  const { plan } = revision;
  const work = new Map(jobs.filter(job => job.mode === 'implement').map(job => [job.taskId, job]));
  for (const job of jobs) {
    if (job.mode === 'review' && job.status !== 'done') work.set(job.taskId, job);
  }
  const pending = new Set(threads.filter(thread => thread.state !== 'confirmed').map(thread => thread.taskId));
  const blocked = dependants(plan, jobs.filter(job => job.status === 'failed' && job.taskId).map(job => job.taskId!));
  return plan.tasks.map(task => {
    const role = plan.roles.find(item => item.id === task.role)!;
    const job = work.get(task.id);
    const reviewing = job?.mode === 'review';
    const person = reviewing ? reviewer : assignments?.find(item => item.roleId === task.role);
    const employee = employees.find(item => item.id === person?.id);
    const waiting = task.dependsOn.filter(id => work.get(id)?.status !== 'done' || pending.has(id));
    const state = job?.status === 'done' ? pending.has(task.id) ? 'publishing' : 'done'
      : job?.status === 'failed' ? 'failed'
      : phase === 'cancelled' || job?.status === 'cancelled' ? 'cancelled'
      : !revision.approved ? 'proposed'
      : job?.status === 'running' ? 'running'
      : limited && job?.status === 'queued' ? 'budget'
      : employee?.paused ? 'paused'
      : blocked.has(task.id) ? 'held'
      : waiting.length ? 'waiting'
      : job?.status ?? 'ready';
    return { key: revision.id + '/' + task.id, projectId, revision: revision.number, task, job, waiting, state,
      desk: reviewing ? '$reviewer' : task.role, role: reviewing ? 'Reviewer' : role.title, employeeId: person?.id, employeeName: person?.name, runnerId: job?.runnerId ?? role.agent.runnerId,
      impact: dependants(plan, [task.id]).size - 1 };
  });
}

export function dependants(plan: Plan, ids: string[]) {
  const reached = new Set(ids);
  for (const parent of reached) {
    for (const task of plan.tasks) if (task.dependsOn.includes(parent)) reached.add(task.id);
  }
  return reached;
}

export function roomCards(view: ProjectView, employees: Employee[] = []) {
  const { id, generation, phase } = view.project;
  const revision = view.revisions.find(item => item.generation === generation);
  return revision ? taskCards(id, phase, revision, view.jobs.filter(job => job.generation === generation),
    view.assignments, view.threads, employees, view.reviewer, !!view.project.budget?.held) : [];
}

export function summarizeCard({ task, job, ...summary }: ReturnType<typeof taskCards>[number]) {
  return { ...summary, roleId: task.role, title: task.title, attempt: job?.attempt ?? 0 };
}
// Legacy coordinators and summaries built directly from a room lack this field.
export type CardSummary = ReturnType<typeof summarizeCard> & { generation?: number };
