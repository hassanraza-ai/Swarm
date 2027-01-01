import { hasAttempts } from './budgets.js';
import { summarizeCard, taskCards } from '../shared/cards.js';
import type { Employee, Plan } from '../shared/protocol.js';
import type { JobView, Phase, ThreadView } from '../shared/views.js';
import type { Database } from './db.js';

type Revision = { project_id: string; generation: number; id: string; number: number; plan: Plan; approved: boolean; limited: number; phase: Phase };
type Work = { project_id: string } & Pick<JobView, 'mode' | 'status' | 'taskId' | 'runnerId' | 'attempt'>;
type Receipt = { project_id: string } & Pick<ThreadView, 'taskId' | 'state'>;
type Person = { revision_id: string; id: string; roleId: string; name: string; title: string };

function indexBy<T>(rows: T[], key: (row: T) => string) {
  const index = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = index.get(id);
    if (list) list.push(row);
    else index.set(id, [row]);
  }
  return index;
}

// Only current plan summaries leave the coordinator. Agent inputs, results,
// discussions, project paths and acceptance text stay out of the company feed.
export async function companyBoard(db: Database, employees: Employee[]) {
  const { rows: plans } = await db.query<Revision>(`
    SELECT r.project_id,r.generation,r.id,r.number,r.plan,r.approved,p.phase,CASE WHEN ${hasAttempts} THEN 0 ELSE 1 END AS limited FROM revisions r
    JOIN projects p ON p.id=r.project_id AND p.generation=r.generation
    ORDER BY p.updated_at DESC,r.id`);
  if (!plans.length) return [];
  const { rows: jobs } = await db.query<Work>(`
    SELECT j.project_id,j.task_id AS "taskId",j.runner_id AS "runnerId",j.attempt,j.status,j.mode
    FROM jobs j JOIN projects p ON p.id=j.project_id AND p.generation=j.generation
    WHERE j.mode='implement' OR (j.mode='review' AND j.status<>'done')`);
  const { rows: staff } = await db.query<Person>(`
    SELECT s.revision_id,s.role_id AS "roleId",s.employee_id AS id,s.name,s.title
    FROM staffing s JOIN revisions r ON r.id=s.revision_id
    JOIN projects p ON p.id=r.project_id AND p.generation=r.generation`);
  const { rows: reviewers } = await db.query<Pick<Person, 'revision_id' | 'id' | 'name'>>(`
    SELECT s.revision_id,s.employee_id AS id,s.name FROM reviewers s JOIN revisions r ON r.id=s.revision_id
    JOIN projects p ON p.id=r.project_id AND p.generation=r.generation`);
  const { rows: threads } = await db.query<Receipt>(`
    SELECT t.project_id,t.task_id AS "taskId",t.state FROM github_threads t
    JOIN projects p ON p.id=t.project_id AND p.generation=t.generation`);
  const work = indexBy(jobs, job => job.project_id);
  const assignments = indexBy(staff, person => person.revision_id);
  const receipts = indexBy(threads, thread => thread.project_id);
  const reviewersByRevision = new Map(reviewers.map(person => [person.revision_id, person]));
  return plans.flatMap(plan => taskCards(plan.project_id, plan.phase, plan,
    work.get(plan.project_id) ?? [], assignments.get(plan.id), receipts.get(plan.project_id),
    employees, reviewersByRevision.get(plan.id), !!plan.limited)
    .map(card => ({ ...summarizeCard(card), generation: plan.generation })));
}
