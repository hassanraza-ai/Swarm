import { completionSchemas, type Task } from './protocol.js';
import type { JobView, ProjectView } from './views.js';

type Revision = ProjectView['revisions'][number];

// A retry or transfer reuses its job. Only a fresh assessment of a
// resubmission is a second review. At the repair limit the last job retains
// its recorded negative verdict even though its status changes to failed.
function taskOutcome(task: Task, jobs: JobView[]) {
  const work = jobs.find(job => job.mode === 'implement' && job.status === 'done');
  const submission = completionSchemas.implement.safeParse(work?.result).data;
  const reviews = jobs.filter(job => job.mode === 'review');
  let incomplete = false;
  const decisions = reviews.flatMap(job => {
    if (job.status !== 'done' && !(job.status === 'failed' && job.result)) return [];
    const verdict = completionSchemas.review.safeParse(job.result).data;
    const passed = verdict?.criteria.every(item => item.passed);
    // A repair replaces the implementer's previous result. Only the
    // accepted commit must still match the saved implementation.
    if (!verdict || verdict.criteria.length !== task.acceptance.length ||
      (passed && (job.status !== 'done' || submission?.task !== task.id || submission.sha !== verdict.sha))) {
      incomplete = true;
      return [];
    }
    return [{ id: job.id, sha: verdict.sha, passed, criteria: verdict.criteria }];
  });
  const latest = decisions.at(-1);
  const status = incomplete ? 'Incomplete evidence'
    : latest?.passed ? 'Passed review'
    : reviews.some(job => job.status === 'failed' && job.result) ? 'Repairs exhausted'
    : latest ? 'Failed criteria'
    : reviews.some(job => job.status === 'failed') ? 'Review interrupted'
    : 'No verdict';
  return { task, status, decisions, reviewed: !incomplete && !!latest,
    passed: !incomplete && !!latest?.passed };
}

export function runOutcomes(revision: Revision, jobs: JobView[]) {
  if (!revision.approved) return;
  const tasks = new Map<string, JobView[]>();
  let delivery;
  for (const job of jobs) {
    if (job.generation !== revision.generation) continue;
    if (job.mode === 'deliver' && job.status === 'done') {
      delivery = completionSchemas.deliver.safeParse(job.result).data;
    }
    if (!job.taskId) continue;
    const records = tasks.get(job.taskId) ?? [];
    records.push(job);
    tasks.set(job.taskId, records);
  }
  const rows = revision.plan.tasks.map(task => taskOutcome(task, tasks.get(task.id) ?? []));
  const reviewed = rows.filter(row => row.reviewed);
  return {
    rows, delivery, reviewed: reviewed.length,
    passed: reviewed.filter(row => row.passed).length,
    firstPass: reviewed.filter(row => row.passed && row.decisions.length === 1).length,
    repeated: reviewed.filter(row => row.decisions.length > 1).length,
  };
}
