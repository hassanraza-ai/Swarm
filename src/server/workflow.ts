import { takeWikiGrant } from './wiki-grants.js';
import { runnerPaused, runnerState, type RunnerControl } from './runner-control.js';
import type { DepartmentApproval } from '../shared/departments.js';
import { assignDepartment, departmentReceipts } from './departments.js';
import { appendEvent } from './history.js';
import { changeMeeting, meetingHistory, meetingReply } from './meetings.js';
import type { MeetingChange } from '../shared/meetings.js';
import type { TeamMapping, TeamPreview } from '../shared/teams.js';
import { loadTeam } from './teams.js';
import { readPolicy, restriction, authorizeAssignment } from './employee-access.js';
import { lastTransfer } from './transfers.js';
import type { TransferSource, TransferOptions, TransferRequest } from '../shared/protocol.js';
import { isDeepStrictEqual } from 'node:util';
import { canDispatch, pausedFor } from './control.js';
import { deadlineFor, projectWithUsage, reserve, usage, withinBudget } from './budgets.js';
import { dependants } from '../shared/cards.js';
import { threads, recordReceipt, queueReviewReceipt, queueThreads } from './mailbox.js';
import type { Destination } from './github-issues.js';
import { assignments, assignPeople, occupied, directory, reviewerFor } from './employees.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import type { Database } from './db.js';
import { z } from 'zod';
import { planSchema, projectSetup, completionSchemas, jobInput, type BudgetIncrease, type Agent, type AgentMode, type Commit, type JobInput,
  type Mode, type OwnerMessage, type Staffing, type Reviewer, type Plan, type ProjectSetup, type Question, type Registration, type RunnerJob, type TownHallMessage } from '../shared/protocol.js';
import type { JobView, Phase, ProjectSummary, ProjectView, RunnerView } from '../shared/views.js';
import { HttpError, requireCondition } from './errors.js';
import { candidatePlan, comparisonAttempts, comparisonHold, comparisonPlan, directStaffing } from '../shared/comparison.js';
import { planProblem, taskOrder, verificationLabels } from '../shared/plan-check.js';
import { assignmentActor, ownerActor, posts, postsAfter, previousOwnerPost, publishResult, savePost } from './town-hall.js';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');

interface Project extends QueryResultRow {
  used: string | number; waiting: string | number;
  id: string; setup: ProjectSetup & { providers?: Pick<RunnerView, 'id' | 'adapters'>[] }; phase: Phase; generation: number; base: string | null;
  question: Question | null; question_job: string | null; feedback: string | null;
  delivery: ProjectView['project']['delivery']; updated_at: Date;
  decisions: { question: string; answer: string }[];
}
interface Job extends QueryResultRow {
  id: string; project_id: string; generation: number; mode: Mode; label: string; runner_id: string;
  adapter: string | null; task_id: string | null; input: JobInput; status: JobView['status'];
  attempt: number; losses: number; error: string | null; result: unknown;
}
export interface Runner extends QueryResultRow {
  id: string; registration: Registration; last_seen: Date; revoked: boolean;
}
interface Revision extends QueryResultRow {
  id: string; generation: number; number: number; plan: Plan; approved: boolean; created_at: Date;
}
type Reader = Database;

function projectSummary(p: Project) {
  return { budget: usage(p), generation: p.generation, id: p.id, name: p.setup.name, repository: p.setup.repository, phase: p.phase,
    updatedAt: p.updated_at.toISOString() };
}
export async function projects(db: Reader): Promise<ProjectSummary[]> {
  const { rows } = await db.query<Project>(projectWithUsage + ' ORDER BY p.updated_at DESC, p.id');
  if (!rows.some(project => project.phase === 'blocked')) return rows.map(projectSummary);
  const failures = await db.query<{ project_id: string; label: string; task_id: string | null; employee: string | null }>(`
    SELECT j.project_id,j.label,j.task_id,j.input->'employee'->>'id' AS employee
    FROM jobs j JOIN projects p ON j.project_id=p.id AND j.generation=p.generation
    WHERE j.status='failed' AND p.phase='blocked' ORDER BY j.created_at,j.id`);
  const active = await db.query<{ project_id: string; id: string; plan: Plan }>(`
    SELECT r.id,r.project_id,r.plan FROM revisions r
    JOIN projects p ON p.id=r.project_id AND p.generation=r.generation WHERE p.phase='blocked' AND r.approved`);
  return rows.map(p => {
    const summary = projectSummary(p);
    const failed = failures.rows.filter(row => row.project_id === p.id);
    if (!failed.length) return p.phase === 'blocked' && p.setup.direct?.compare
      ? { ...summary, blocker: { label: comparisonHold, count: 1, affected: 0 } } : summary;
    const revision = active.rows.find(row => row.project_id === p.id);
    const taskIds = failed.flatMap(row => row.task_id ? [row.task_id] : []);
    const affected = revision ? dependants(revision.plan, taskIds).size - taskIds.length : 0;
    const first = failed[0];
    return { ...summary, blocker: { label: first.label, count: failed.length, affected,
      employeeId: first.employee ?? undefined,
      taskKey: revision && first.task_id ? revision.id + '/' + first.task_id : undefined } };
  });
}
export async function runners(db: Reader): Promise<RunnerView[]> {
  const { rows } = await db.query<Runner & RunnerControl>(`
    SELECT r.id,r.registration,r.revoked,r.last_seen,COALESCE(c.paused,false) AS paused,COALESCE(c.version,0) AS version
    ${runnerState} ORDER BY r.registration->>'name', r.id`);
  return rows.map(r => ({ ...r.registration, id: r.id, revoked: r.revoked, lastSeen: r.last_seen.toISOString(),
    control: { paused: r.paused, version: r.version } }));
}
async function project(db: Reader, id: string) {
  const { rows: [row] } = await db.query<Project>(projectWithUsage + ' WHERE p.id=$1', [id]);
  requireCondition(row, 'Project not found', 404);
  return row;
}
async function jobs(db: Reader, p: Project, currentOnly = true) {
  const { rows } = await db.query<Job>(
    'SELECT * FROM jobs WHERE project_id=$1' + (currentOnly ? ' AND generation=$2' : '') + ' ORDER BY created_at,id',
    currentOnly ? [p.id, p.generation] : [p.id]);
  return rows;
}
async function revisions(db: Reader, p: Project) {
  return (await db.query<Revision>('SELECT * FROM revisions WHERE project_id=$1 ORDER BY number DESC', [p.id])).rows;
}
export async function details(db: Reader, id: string, fullHistory = false): Promise<ProjectView> {
  const p = await project(db, id);
  const history = await revisions(db, p);
  // The previous roster is evidence for the approval sheet only. Keep it
  // separate from live assignments, exports and runner inputs. Revision IDs
  // come from this project's history, never from the client or the directory.
  const previous = !fullHistory && p.phase === 'review'
    ? history.find(row => row.approved && row.number < history[0].number) : undefined;
  const current = history[0]?.generation === p.generation && history[0].approved ? history[0] : undefined;
  const receipts = await departmentReceipts(db, id);
  const { rows: events } = await db.query<{ id: string; generation: number; message: string; created_at: Date }>(
    'SELECT * FROM events WHERE project_id=$1 ORDER BY id DESC' + (fullHistory ? '' : ' LIMIT 200'), [id]);
  return {
    project: { ...projectSummary(p), setup: projectSetup.parse(p.setup), base: p.base, generation: p.generation, question: p.question,
      questionJob: p.question_job, decisions: p.decisions, delivery: p.delivery },
    threads: await threads(db, p),
    previousApproval: previous && {
      revisionId: previous.id, assignments: await assignments(db, previous.id), reviewer: await reviewerFor(db, previous.id),
    },
    reviewer: current ? await reviewerFor(db, current.id) : undefined,
    assignments: current ? await assignments(db, current.id) : [],
    revisions: history.map(r => ({ id: r.id, generation: r.generation, number: r.number, plan: r.plan,
      approved: r.approved, department: receipts.get(r.id), createdAt: r.created_at.toISOString() })),
    jobs: (await jobs(db, p, false)).map(j => ({
      id: j.id, generation: j.generation, label: j.label, mode: j.mode, status: j.status, attempt: j.attempt,
      runnerId: j.runner_id, adapter: j.adapter, taskId: j.task_id, error: j.error, result: j.result,
      ...(fullHistory ? { input: j.input } : {}),
    })),
    meetings: await meetingHistory(db, p, fullHistory ? 'all' : 'latest'),
    discussion: await posts(db, p.id, fullHistory ? undefined : 150),
    events: events.map(e => ({ id: String(e.id), generation: e.generation, message: e.message, createdAt: e.created_at.toISOString() })),
  };
}
export async function activity(db: Database, p: Project, message: string) {
  await appendEvent(db, p.id, p.generation, message);
  await db.query('UPDATE projects SET updated_at=now() WHERE id=$1', [p.id]);
}

export async function meeting(db: Database, projectId: string, change: MeetingChange) {
  const p = await project(db, projectId);
  requireCondition(!p.setup.direct?.compare || change.type !== 'start',
    'Meetings are unavailable while comparing independent submissions.');
  await activity(db, p, await changeMeeting(db, p, (await revisions(db, p))[0], change));
}

export async function pastMeeting(db: Database, projectId: string, number: number) {
  const [item] = await meetingHistory(db, await project(db, projectId), number);
  requireCondition(item, 'Meeting not found', 404);
  return item;
}

export async function postOwnerMessage(db: Database, projectId: string, message: OwnerMessage) {
  const p = await project(db, projectId);
  const previous = await previousOwnerPost(db, p.id, p.generation, message);
  if (previous) return previous;
  await meetingReply(db, p, message);
  const id = await savePost(db, p.id, p.generation, ownerActor, message, message.receipt?.id);
  await activity(db, p, 'Owner posted in Town Hall');
  return id;
}

export async function readAgentDiscussion(db: Database, runner: Runner, jobId: string, lease: string, after?: string) {
  const { j, p } = await leasedJob(db, runner, jobId, lease);
  requireCondition(!p.setup.direct?.compare, 'Town Hall is isolated for comparisons', 403);
  requireCondition(j.adapter, 'Only agent assignments can read Town Hall', 422);
  return postsAfter(db, p.id, after);
}

export async function postAgentMessage(db: Database, runner: Runner, jobId: string, lease: string, message: TownHallMessage) {
  const { j, p } = await leasedJob(db, runner, jobId, lease);
  requireCondition(!p.setup.direct?.compare, 'Town Hall is isolated for comparisons', 403);
  requireCondition(j.adapter, 'Only agent assignments can post in Town Hall', 422);
  const actor = assignmentActor(j);
  const role = j.mode === 'review' ? '$reviewer' : j.mode === 'implement' ? j.input.task?.role : undefined;
  const live = runner.registration.adapters.find(a => a.name === j.adapter)?.manifest?.discussion !== 'snapshot';
  const respond = await meetingReply(db, p, message, role && live ? { role, author: actor.author, jobId } : undefined);
  const id = await savePost(db, p.id, p.generation, actor, message);
  await respond?.(id);
  await activity(db, p, actor.role + ' posted in Town Hall');
  return id;
}

async function setPhase(db: Database, p: Project, phase: Phase) {
  await db.query('UPDATE projects SET phase=$2,updated_at=now() WHERE id=$1', [p.id, phase]);
  p.phase = phase;
}
async function eligible(db: Reader, setup: ProjectSetup) {
  return (await runners(db)).filter(r => !r.revoked && setup.runnerIds.includes(r.id));
}
function supports(runner: RunnerView, adapter: string, mode: AgentMode) {
  return runner.adapters.some(a => a.name === adapter && a.modes.includes(mode));
}
function canRun(roster: RunnerView[], assignment: Agent, mode: AgentMode) {
  return roster.some(r => r.id === assignment.runnerId && supports(r, assignment.adapter, mode));
}
async function checkSetup(db: Reader, setup: ProjectSetup) {
  const roster = await eligible(db, setup);
  requireCondition(!setup.limits || roster.every(runner => runner.timed),
    'Update and pair every selected runner to use time limits.', 422);
  requireCondition(roster.some(r => r.id === setup.publisherId && r.publisher), 'Choose an eligible publishing runner', 422);
  if (setup.direct) {
    requireCondition(setup.limits, 'Set attempt and time limits for this assignment', 422);
    requireCondition(canRun(roster, setup.lead, 'implement'), 'Choose an eligible implementation adapter', 422);
    const employees = await directory(db);
    const employee = employees.find(person => person.id === setup.direct?.employeeId);
    requireCondition(employee && !employee.paused, 'Choose an active employee for this assignment', 422);
    await authorizeAssignment(db, employee.id, setup, 'implement', setup.lead.runnerId);
    const other = setup.direct.compare;
    if (other) {
      requireCondition(setup.limits.attempts >= comparisonAttempts, 'Reserve at least four attempts for two submissions and two reviews', 422);
      requireCondition(employee.id !== other.employeeId && employees.some(person => person.id === other.employeeId && !person.paused),
        'Choose a different active employee for the second submission', 422);
      requireCondition(canRun(roster, other.agent, 'implement'), 'Choose an eligible second implementation adapter', 422);
      await authorizeAssignment(db, other.employeeId, setup, 'implement', other.agent.runnerId);
      requireCondition(roster.some(r => r.adapters.some(a => a.modes.includes('review'))),
        'Include a review adapter for the independent evaluator', 422);
    }
  } else {
    requireCondition(['delegate', 'draft', 'revise'].every(mode => canRun(roster, setup.lead, mode as AgentMode)),
      'Choose an eligible lead adapter that supports delegation, drafting, and revision', 422);
    for (const mode of ['investigate', 'critique', 'implement'] as const) {
      requireCondition(roster.some(r => r.adapters.some(a => a.modes.includes(mode))),
        'An eligible adapter must support ' + mode, 422);
    }
  }
  // The coordinator takes the snapshot. Client input never supplies these permissions or budgets.
  return { ...setup, providers: roster.map(({ id, adapters }) => ({ id, adapters })) };
}
function unchangedProvider(p: Project, runnerId: string, registration: Registration, job: Job) {
  if (p.setup.limits && !registration.timed) return false;
  const current = registration.adapters.find(a => a.name === job.adapter && a.modes.includes(job.mode as AgentMode));
  if (!current) return false;
  // Legacy projects must explicitly revise their setup before using a newly introduced metered provider.
  if (!p.setup.providers) return !['claude', 'gemini', 'opencode'].includes(current.manifest?.provider ?? '');
  const selected = p.setup.providers.find(r => r.id === runnerId)?.adapters.find(a => a.name === job.adapter);
  return selected?.modes.includes(job.mode as AgentMode) && isDeepStrictEqual(selected.manifest, current.manifest);
}
export function orderedTasks(plan: Plan) {
  const order = taskOrder(plan);
  if (typeof order === 'string') throw new HttpError(422, order);
  return order;
}
function directPlan(setup: ProjectSetup) {
  const { direct, lead, name, objective } = setup;
  requireCondition(direct, 'Direct assignment details are missing', 422);
  if (direct.compare) return planSchema.parse(comparisonPlan(setup));
  return planSchema.parse({
    summary: 'Direct assignment · ' + name,
    teams: [{ id: 'direct', name: 'Direct assignment', mission: objective }],
    roles: [{ id: 'assignee', title: 'Assignee', team: 'direct', agent: lead }],
    tasks: [{ id: 'direct', title: name, instructions: objective, role: 'assignee',
      dependsOn: [], acceptance: direct.acceptance }],
    checks: [direct.check],
  });
}

async function propose(db: Database, p: Project, plan: Plan) {
  const [last] = await revisions(db, p);
  const number = (last?.number ?? 0) + 1;
  await db.query('INSERT INTO revisions(id,project_id,generation,number,plan) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(), p.id, p.generation, number, plan]);
  await setPhase(db, p, 'review');
  await activity(db, p, 'Revision ' + number + ' is ready for your approval');
}

function validatePlan(plan: Plan, roster: RunnerView[]) {
  const problem = planProblem(plan, agent => canRun(roster, agent, 'implement'));
  if (problem) throw new HttpError(422, problem);
}
async function enqueue(db: Database, p: Project, mode: Mode, label: string, runnerId: string, adapter: string | null,
  input: JobInput = {}, taskId: string | null = null) {
  await db.query(`
    INSERT INTO jobs(id,project_id,generation,mode,label,runner_id,adapter,input,task_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
  `, [randomUUID(), p.id, p.generation, mode, label, runnerId, adapter, input, taskId]);
  await activity(db, p, 'Queued ' + label);
}
async function lead(db: Database, p: Project, mode: 'delegate' | 'draft' | 'revise', input: JobInput = {}) {
  const roster = await eligible(db, p.setup);
  await enqueue(db, p, mode, { delegate: 'Delegate investigations', draft: 'Draft execution plan', revise: 'Revise execution plan' }[mode],
    p.setup.lead.runnerId, p.setup.lead.adapter, {
      ...input, roster: roster.map(r => ({ id: r.id, name: r.name, adapters: r.adapters })),
    });
}
async function collectEvidence(db: Database, p: Project): Promise<JobInput['evidence']> {
  const all = await jobs(db, p);
  return all.filter(j => j.status === 'done' && (j.mode === 'investigate' || j.mode === 'critique'))
    .map(j => ({ mode: j.mode as 'investigate' | 'critique', label: j.label, report: z.json().parse(j.result) }));
}
function specialist(roster: RunnerView[], mode: 'investigate' | 'critique', preferred: string) {
  const sorted = [...roster].sort((a, b) =>
    Number(b.id === preferred) - Number(a.id === preferred));
  for (const runner of sorted) {
    const adapter = runner.adapters.find(a => a.modes.includes(mode));
    if (adapter) return { runner, adapter };
  }
  return undefined;
}
export async function createProject(db: Database, setup: ProjectSetup, id = randomUUID()) {
  const pinned = await checkSetup(db, setup);
  await db.query("INSERT INTO projects(id,setup,phase) VALUES($1,$2,'planning')", [id, pinned]);
  const p = await project(db, id);
  await activity(db, p, 'Project objective: ' + setup.objective + (setup.constraints ? '\nConstraints: ' + setup.constraints : ''));
  if (setup.limits) await activity(db, p, 'Owner allowed ' + setup.limits.attempts + ' agent attempts of ' + setup.limits.minutes + ' minutes each');
  await enqueue(db, p, 'inspect', 'Record repository revision', setup.lead.runnerId, null);
  return id;
}

export async function raiseBudget(db: Database, projectId: string, change: BudgetIncrease) {
  const p = await project(db, projectId);
  const limits = p.setup.limits;
  requireCondition(limits && p.generation === change.generation && limits.attempts === change.previous &&
    !['cancelled', 'delivered', 'verifying'].includes(p.phase), 'Run or budget changed. Review the current limits.');
  requireCondition(change.attempts > limits.attempts, 'The new attempt limit must be higher.', 422);
  const setup = { ...p.setup, limits: { ...limits, attempts: change.attempts } };
  await db.query('UPDATE projects SET setup=$2 WHERE id=$1', [projectId, setup]);
  await activity(db, p, 'Owner raised the agent attempt limit from ' + limits.attempts + ' to ' + change.attempts);
}

async function reviewQuestion(db: Database, p: Project, j: Job, question: Question) {
  await db.query('UPDATE projects SET question=$2,question_job=$3 WHERE id=$1', [p.id, question, j.id]);
  await setPhase(db, p, 'owner_input');
  await activity(db, p, 'The project lead requested a decision');
}
export async function answer(db: Database, projectId: string, questionJob: string, value: string) {
  const p = await project(db, projectId);
  requireCondition(p.phase === 'owner_input' && p.question && p.question_job === questionJob, 'This question is no longer pending');
  const j = (await jobs(db, p)).find(job => job.id === questionJob);
  requireCondition(j, 'Planning job is missing');
  await db.query('UPDATE projects SET question=NULL,question_job=NULL,decisions=$2 WHERE id=$1',
    [p.id, JSON.stringify([...p.decisions, { question: p.question.prompt, answer: value }])]);
  await setPhase(db, p, 'planning');
  await enqueue(db, p, j.mode, j.label, j.runner_id, j.adapter, j.input);
  await activity(db, p, 'Owner answered the planning question');
}
export async function requestRevision(db: Database, projectId: string, feedback: string, setup?: ProjectSetup, scheduled = false) {
  const p = await project(db, projectId);
  requireCondition(['review', 'blocked', 'cancelled', 'owner_input', 'delivered'].includes(p.phase), 'Cancel active work before requesting a revision');
  requireCondition(!p.setup.direct || setup, 'Provide the revised assignment or a managed project brief.', 422);
  if (setup) {
    requireCondition(!p.setup.limits || setup.limits, 'Retain agent limits when revising a bounded run.', 422);
    requireCondition(setup.repository === p.setup.repository && setup.branch === p.setup.branch,
      'Create a separate project for a different repository or branch', 422);
    setup = await checkSetup(db, setup);
  }
  await db.query("UPDATE jobs SET status='cancelled',lease_hash=NULL WHERE project_id=$1 AND generation=$2 AND status IN ('queued','running')",
    [p.id, p.generation]);
  await db.query(`
    UPDATE projects SET generation=generation+1,phase='planning',base=NULL,
    feedback=$2,question=NULL,question_job=NULL,delivery=NULL,setup=COALESCE($3,setup) WHERE id=$1
  `, [p.id, feedback, setup ?? null]);
  const current = await project(db, p.id);
  await activity(db, current, scheduled ? feedback + ' · awaiting a new approval' : 'Owner requested a revised plan: ' + feedback);
  if (setup && (p.setup.objective !== setup.objective || p.setup.constraints !== setup.constraints)) {
    await activity(db, current, 'Project objective: ' + setup.objective + (setup.constraints ? '\nConstraints: ' + setup.constraints : ''));
  }
  const limits = current.setup.limits;
  if (limits) await activity(db, current, 'Owner allowed ' + limits.attempts + ' agent attempts of ' + limits.minutes + ' minutes each');
  await enqueue(db, current, 'inspect', 'Record repository revision', current.setup.lead.runnerId, null);
}
export async function requeueLocalAttempts(db: Database, projectId: string, runnerId: string) {
  const p = await project(db, projectId);
  if (p.setup.limits) {
    for (const j of await jobs(db, p)) {
      if (j.runner_id === runnerId && j.status === 'running' && (await deadlineFor(db, p, j) ?? Infinity) <= Date.now()) {
        await fail(db, p, j, 'Agent time limit reached. Review progress before retrying.');
      }
    }
  }
  const { rows } = await db.query<{ label: string }>(`
    UPDATE jobs SET status='queued',lease_hash=NULL,lease_until=NULL
    WHERE project_id=$1 AND generation=$2 AND runner_id=$3 AND status='running'
    RETURNING label
  `, [projectId, p.generation, runnerId]);
  for (const row of rows) await activity(db, p, 'Requeued ' + row.label + ' after reopening the local project');
}

export async function recordApplied(db: Database, projectId: string) {
  const p = await project(db, projectId);
  requireCondition(p.delivery && !p.delivery.url, 'There is no verified local delivery');
  await db.query('UPDATE projects SET delivery=$2 WHERE id=$1', [projectId, { ...p.delivery, applied: true }]);
  await activity(db, p, 'Applied the verified integration branch to ' + p.setup.branch);
}

export async function cancel(db: Database, projectId: string) {
  const p = await project(db, projectId);
  requireCondition(!['delivered', 'cancelled'].includes(p.phase), 'This project cannot be cancelled');
  await db.query("UPDATE jobs SET status='cancelled',lease_hash=NULL WHERE project_id=$1 AND generation=$2 AND status IN ('queued','running')",
    [p.id, p.generation]);
  await setPhase(db, p, 'cancelled');
  await activity(db, p, 'Owner cancelled this run');
}

async function dispatchTasks(db: Database, p: Project, revision: Revision) {
  const { plan } = revision;
  if (p.phase !== 'executing' && p.phase !== 'blocked') return;
  const all = await jobs(db, p);
  // A failed integration or review must never enqueue a second delivery.
  if (all.some(job => job.mode === 'deliver')) return;
  const people = await assignments(db, revision.id);
  const implementation = all.filter(j => j.mode === 'implement');
  const pending = new Set((await threads(db, p)).filter(thread => thread.state !== 'confirmed').map(thread => thread.taskId));
  const reviewer = await reviewerFor(db, revision.id);
  const reviewed = new Set<string>();
  const accepted = new Set(all.filter(job => job.mode === 'review' && job.status === 'done')
    .flatMap(job => {
      const verdict = completionSchemas.review.parse(job.result);
      const key = job.task_id + '/' + verdict.sha;
      reviewed.add(key);
      return verdict.criteria.every(item => item.passed) ? [key] : [];
    }));
  const completed = new Map(implementation.filter(j => j.status === 'done' && !pending.has(j.task_id!) &&
    (!reviewer || accepted.has(j.task_id + '/' + (j.result as Commit).sha)))
    .map(j => [j.task_id, j.result as Commit]));
  const order = orderedTasks(plan);
  for (const task of order) {
    if (implementation.some(j => j.task_id === task.id) || !task.dependsOn.every(dep => completed.has(dep))) continue;
    const dependencies = new Set(task.dependsOn);
    for (const prior of [...order].reverse()) {
      if (dependencies.has(prior.id)) prior.dependsOn.forEach(dep => dependencies.add(dep));
    }
    const commits = order.filter(prior => dependencies.has(prior.id)).map(prior => completed.get(prior.id)!);
    const role = plan.roles.find(role => role.id === task.role)!;
    const person = people.find(employee => employee.roleId === role.id);
    const employee = person ? { id: person.id, name: person.name, title: person.title } : undefined;
    await enqueue(db, p, 'implement', task.title, role.agent.runnerId, role.agent.adapter, { task, plan, commits, employee }, task.id);
  }
  let selected = order;
  if (p.setup.direct?.compare) {
    // No repair loop or early winner. Wait for both independently reviewed
    // commits and the configured handoff receipts, in either completion order.
    if (p.phase !== 'executing' || pending.size || !reviewer || order.length !== 2 ||
      !order.every(task => implementation.some(job => job.task_id === task.id && job.status === 'done' &&
        reviewed.has(task.id + '/' + (job.result as Commit).sha)))) return;
    if (completed.size !== 1) {
      await setPhase(db, p, 'blocked');
      await activity(db, p, (completed.size ? 'Both candidates passed. ' : 'Neither candidate passed. ') + comparisonHold);
      return;
    }
    selected = order.filter(task => completed.has(task.id));
    await activity(db, p, 'Only ' + selected[0].title + ' passed every criterion. Verifying that submission alone.');
  }
  if (p.phase === 'executing' && completed.size === selected.length) {
    await setPhase(db, p, 'verifying');
    await enqueue(db, p, 'deliver', p.setup.repository === 'local' ? 'Integrate and verify local branch' : 'Integrate, verify, and open pull request', p.setup.publisherId, null,
      { plan: p.setup.direct?.compare ? candidatePlan(plan, selected[0].id) : plan,
        ...(reviewer && p.base ? { reviewedBase: p.base } : {}), commits: selected.map(task => completed.get(task.id)!) });
  }
}
async function enqueueReview(db: Database, p: Project, plan: Plan, worker: Job, submission: Commit,
  reviewer: NonNullable<Awaited<ReturnType<typeof reviewerFor>>>) {
  const { runnerId, adapter, ...employee } = reviewer;
  await enqueue(db, p, 'review', ('Review · ' + worker.label).slice(0, 100), runnerId, adapter, {
    employee, task: worker.input.task, plan, submission,
  }, worker.task_id);
}

export async function resumeAfterPublication(db: Database, projectId: string, generation: number,
  review?: { task: string; attempt: number }) {
  const p = await project(db, projectId);
  if (p.generation !== generation || !['executing', 'blocked'].includes(p.phase)) return;
  const revision = (await revisions(db, p)).find(item => item.generation === generation && item.approved);
  if (!revision) return;
  if (!review) return dispatchTasks(db, p, revision);
  const worker = (await jobs(db, p)).find(job => job.mode === 'implement' && job.task_id === review.task &&
    job.status === 'done' && job.attempt === review.attempt);
  const reviewer = await reviewerFor(db, revision.id);
  requireCondition(worker && reviewer, 'Review receipt no longer matches the approved submission.');
  await enqueueReview(db, p, revision.plan, worker, completionSchemas.implement.parse(worker.result), reviewer);
}

export async function previewTeam(db: Database, projectId: string, input: TeamMapping): Promise<TeamPreview> {
  const p = await project(db, projectId);
  const [revision] = await revisions(db, p);
  requireCondition(p.phase === 'review' && revision?.id === input.revisionId && revision.generation === p.generation,
    'This revision is no longer awaiting approval');
  requireCondition(!p.setup.direct, 'Revise the direct assignment to change its employee.', 422);
  const team = await loadTeam(db, input.templateId);
  const members = new Set(input.people.map(item => item.employeeId));
  const unassigned = input.unassigned ?? [];
  const remaining = team.members.filter(id => !members.has(id));
  requireCondition(members.size > 0 && [...members].every(id => team.members.includes(id)) &&
    remaining.length === unassigned.length && remaining.every(id => unassigned.includes(id)),
    'Assign every member to a role or confirm exactly who stays out of this plan.', 422);
  requireCondition(new Set(input.people.map(item => item.roleId)).size === input.people.length,
    'Choose one employee per role.', 422);
  const roster = await eligible(db, p.setup);
  validatePlan(revision.plan, roster);
  for (const { employeeId, roleId } of input.people) {
    const role = revision.plan.roles.find(item => item.id === roleId);
    requireCondition(role, 'Choose a role in this plan.', 422);
    await authorizeAssignment(db, employeeId, p.setup, 'implement', role.agent.runnerId);
  }
  if (team.reviewerId) {
    const policy = await readPolicy(db, team.reviewerId);
    requireCondition(roster.some(r => !restriction(policy, p.setup, 'review', r.id) &&
      r.adapters.some(adapter => adapter.modes.includes('review'))),
      'This reviewer has no eligible review computer in the project.', 422);
  }
  return { revisionId: revision.id, people: input.people, reviewerId: team.reviewerId };
}

export async function approve(db: Database, projectId: string, revisionId: string, staffing: Staffing = [], dest?: Destination,
  review?: Reviewer, department?: DepartmentApproval) {
  const p = await project(db, projectId);
  const [revision] = await revisions(db, p);
  requireCondition(p.phase === 'review' && revision?.id === revisionId && revision.generation === p.generation,
    'This revision is no longer awaiting approval');
  const current = await checkSetup(db, p.setup);
  if (p.setup.direct) {
    requireCondition(!p.setup.direct.compare || review, 'Choose an independent evaluator for both submissions', 422);
    requireCondition(isDeepStrictEqual(staffing, directStaffing(p.setup.direct)),
      'Confirm the original assignee or revise the assignment.', 422);
    requireCondition(isDeepStrictEqual(revision.plan, directPlan(p.setup)),
      'Assignment scope changed. Request a new revision.');
    const pinned = p.setup.providers;
    requireCondition(pinned && pinned.length === current.providers.length &&
      current.providers.every(provider => isDeepStrictEqual(pinned.find(item => item.id === provider.id), provider)),
      'Eligible computers or providers changed. Request a new revision.');
  }
  validatePlan(revision.plan, await eligible(db, p.setup));
  if (department) {
    const name = await assignDepartment(db, revisionId, p.setup, revision.plan, staffing, review, department);
    await activity(db, p, 'Owner assigned revision ' + revision.number + ' to ' + name +
      ' with director review and a shared run limit of ' + department.attempts + ' attempts');
  }
  if (review) {
    requireCondition(canRun(await eligible(db, p.setup), review, 'review'), 'Select a review-capable computer in this project', 422);
    const person = (await directory(db)).find(item => item.id === review.employeeId);
    requireCondition(person && !person.paused, 'Choose an available reviewer', 422);
    requireCondition(!staffing.some(item => item.employeeId === person.id), 'The reviewer cannot implement this plan', 422);
    await authorizeAssignment(db, person.id, p.setup, 'review', review.runnerId);
    await db.query('INSERT INTO reviewers(revision_id,employee_id,name,title,runner_id,adapter) VALUES($1,$2,$3,$4,$5,$6)',
      [revisionId, person.id, person.name, person.title, review.runnerId, review.adapter]);
    await activity(db, p, 'Owner requested independent review by ' + person.name +
      (p.setup.direct?.compare ? ' for both candidates without automatic repairs' : ' with up to two repairs per task'));
  }
  for (const { employeeId, roleId } of staffing) {
    const role = revision.plan.roles.find(item => item.id === roleId);
    if (role) await authorizeAssignment(db, employeeId, p.setup, 'implement', role.agent.runnerId);
  }
  await assignPeople(db, revisionId, revision.plan, staffing);
  if (dest) {
    requireCondition(p.setup.repository !== 'local', 'Only GitHub projects can publish handoffs', 422);
    await queueThreads(db, p, p.setup.name, revision.plan, dest);
    await activity(db, p, 'Owner enabled GitHub task handoffs in ' + dest.repository);
  }
  await db.query('UPDATE revisions SET approved=true WHERE id=$1', [revisionId]);
  await setPhase(db, p, 'executing');
  await activity(db, p, 'Owner approved revision ' + revision.number);
  await dispatchTasks(db, p, revision);
}

export async function enroll(db: Database, registration: Registration, code: string) {
  const used = await db.query('DELETE FROM enrollment_codes WHERE code_hash=$1 AND expires_at>now() RETURNING code_hash', [hash(code)]);
  requireCondition(used.rowCount, 'Enrollment code is invalid or expired', 401);
  const id = randomUUID(), secret = token();
  await db.query('INSERT INTO runners(id,token_hash,registration) VALUES($1,$2,$3)', [id, hash(secret), registration]);
  return { id, token: secret };
}
export async function identifyRunner(db: Database, secret: string) {
  const { rows: [runner] } = await db.query<Runner>('SELECT * FROM runners WHERE token_hash=$1 AND NOT revoked', [hash(secret)]);
  requireCondition(runner, 'Runner credentials are invalid or revoked', 401);
  return runner;
}
async function replacement(db: Database, p: Project, job: Job) {
  if (!job.adapter || !['implement', 'investigate', 'critique'].includes(job.mode)) return job.runner_id;
  const roster = await runners(db);
  const prior = roster.find(r => r.id === job.runner_id);
  if (!prior || !unchangedProvider(p, prior.id, prior, job)) return job.runner_id;
  const expected = prior.adapters.find(a => a.name === job.adapter)!.manifest;
  const person = job.input.employee;
  const policy = person ? await readPolicy(db, person.id) : null;
  return roster.find(r => (!person || !restriction(policy, p.setup, job.mode, r.id)) &&
    r.id !== job.runner_id && !r.revoked && !r.control?.paused && p.setup.runnerIds.includes(r.id) &&
    Date.now() - Date.parse(r.lastSeen) < 60_000 && unchangedProvider(p, r.id, r, job) &&
    isDeepStrictEqual(r.adapters.find(a => a.name === job.adapter)?.manifest, expected))?.id ?? job.runner_id;
}
async function fail(db: Database, p: Project, j: Job, error: string) {
  await db.query("UPDATE jobs SET status='failed',error=$2,lease_hash=NULL,lease_until=NULL WHERE id=$1", [j.id, error]);
  await setPhase(db, p, 'blocked');
  await activity(db, p, j.label + ' blocked · ' + error.slice(0, 300));
}
export async function reap(db: Database) {
  const { rows } = await db.query<Job & { revoked: boolean }>(`
    SELECT j.*,r.revoked FROM jobs j JOIN runners r ON r.id=j.runner_id JOIN projects p ON p.id=j.project_id
    WHERE p.generation=j.generation AND ((j.status='running' AND j.lease_until<=now())
      OR (j.status IN ('queued','running') AND r.revoked))
  `);
  for (const j of rows) {
    const p = await project(db, j.project_id);
    const interrupted = !j.revoked && j.status === 'running' && await runnerPaused(db, j.runner_id);
    if (j.status === 'running' && (interrupted || await pausedFor(db, p.id, p.generation))) {
      await db.query("UPDATE jobs SET status='queued',lease_hash=NULL,lease_until=NULL WHERE id=$1", [j.id]);
      await activity(db, p, (interrupted ? 'Computer' : 'Company') + ' pause interrupted ' + j.label + '. Requeued for resume.');
      continue;
    }
    if (j.status === 'running' && (await deadlineFor(db, p, j) ?? Infinity) <= Date.now()) {
      await fail(db, p, j, 'Agent time limit reached. Review progress before retrying.');
      continue;
    }
    const next = await replacement(db, p, j);
    if (j.losses >= 1 || (next === j.runner_id && (await runners(db)).find(r => r.id === next)?.revoked)) {
      await fail(db, p, j, 'Runner disconnected or was revoked. Retry or revise the runner assignment.');
      continue;
    }
    await db.query(`
      UPDATE jobs SET status='queued',runner_id=$2,lease_hash=NULL,lease_until=NULL,losses=losses+1 WHERE id=$1
    `, [j.id, next]);
    await activity(db, p, 'Requeued ' + j.label + ' after runner disconnected');
  }
}
async function transferContext(db: Database, projectId: string, source: TransferSource) {
  const p = await project(db, projectId);
  const [revision] = await revisions(db, p);
  const job = (await jobs(db, p)).find(j => j.id === source.jobId);
  requireCondition(revision?.approved && revision.id === source.revisionId && revision.generation === p.generation &&
    ['executing', 'blocked'].includes(p.phase) && job && (job.mode === 'implement' || job.mode === 'review') &&
    job.task_id && job.adapter && !job.result && (job.status === 'queued' || job.status === 'failed') &&
    job.status === source.status && job.attempt === source.attempt &&
    job.runner_id === source.from.runnerId && job.adapter === source.from.adapter,
    'The assignment changed or is no longer transferable. Reopen its task.');
  requireCondition(p.setup.providers, 'Revise the project to register eligible providers before transferring work.');
  const prior = await lastTransfer(db, job.id);
  const roster = await eligible(db, p.setup);
  const destinations: TransferOptions['destinations'] = [];
  const person = job.input.employee;
  const policy = person ? await readPolicy(db, person.id) : null;
  for (const runner of roster) {
    if (person && restriction(policy, p.setup, job.mode, runner.id)) continue;
    if (runner.control?.paused || Date.now() - Date.parse(runner.lastSeen) >= 60_000) continue;
    for (const { name: adapter, manifest } of runner.adapters) {
      if (!manifest || (runner.id === job.runner_id && adapter === job.adapter)) continue;
      if (!unchangedProvider(p, runner.id, runner, { ...job, adapter })) continue;
      destinations.push({ runnerId: runner.id, name: runner.name, adapter, manifest });
    }
  }
  return { p, job, options: { version: prior?.version ?? 0, destinations } };
}

export async function transferOptions(db: Database, projectId: string, source: TransferSource): Promise<TransferOptions> {
  return (await transferContext(db, projectId, source)).options;
}

export async function transfer(db: Database, projectId: string, choice: TransferRequest) {
  const { p, job, options } = await transferContext(db, projectId, choice);
  const target = options.destinations.find(item => item.runnerId === choice.to.runnerId && item.adapter === choice.to.adapter);
  requireCondition(choice.confirmed === true && options.version === choice.version && target &&
    isDeepStrictEqual(target.manifest, choice.to.manifest),
    'The transfer changed or the destination is no longer eligible. Review the available providers again.');
  const number = options.version + 1;
  await db.query(`INSERT INTO job_transfers(job_id,version,revision_id,attempt,from_runner,from_adapter,
    to_runner,to_adapter,employee_id,submission_sha,transferred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [job.id, number, choice.revisionId, job.attempt, job.runner_id, job.adapter, target.runnerId, target.adapter,
    job.input.employee?.id ?? null, job.input.submission?.sha ?? null, new Date().toISOString()]);
  await db.query(`UPDATE jobs SET runner_id=$2,adapter=$3,losses=0,lease_hash=NULL,lease_until=NULL WHERE id=$1`,
    [job.id, target.runnerId, target.adapter]);
  await activity(db, p, 'Owner transferred ' + job.mode + ' · ' + job.task_id + ' after ' + job.attempt +
    (job.attempt === 1 ? ' attempt from ' : ' attempts from ') + job.runner_id + '/' + job.adapter + ' to ' + target.name + ' (' + target.runnerId +
    ')/' + target.adapter + ' · ' + target.manifest.provider);
  if (job.status === 'failed') await retry(db, p.id, job.id, job.attempt);
  return { version: number };
}

export async function retry(db: Database, projectId: string, jobId: string, attempt?: number) {
  const p = await project(db, projectId);
  const all = await jobs(db, p);
  const j = all.find(job => job.id === jobId && job.status === 'failed');
  requireCondition(p.phase === 'blocked' && j, 'This job cannot be retried');
  requireCondition(j.mode !== 'review' || !j.result, 'Repair limit reached. Request a new plan revision.');
  requireCondition(attempt === undefined || j.attempt === attempt, 'Attempt changed. Review the latest failure.');
  const roster = await eligible(db, p.setup);
  const next = roster.some(r => r.id === j.runner_id) ? j.runner_id : await replacement(db, p, j);
  requireCondition(roster.some(r => r.id === next), 'This job needs an eligible runner. Revise the project to change the runner.');
  if (j.input.employee) await authorizeAssignment(db, j.input.employee.id, p.setup, j.mode, next);
  await db.query("UPDATE jobs SET status='queued',runner_id=$2,error=NULL,losses=0 WHERE id=$1", [j.id, next]);
  if (!all.some(other => other.id !== j.id && other.status === 'failed')) {
    await setPhase(db, p, ['implement', 'review'].includes(j.mode) ? 'executing' : j.mode === 'deliver' ? 'verifying' : 'planning');
    const approved = (await revisions(db, p)).find(r => r.generation === p.generation && r.approved);
    if (approved) await dispatchTasks(db, p, approved);
  }
  await activity(db, p, 'Owner retried ' + j.label);
}

const leaseSeconds = 60;
export async function claim(db: Database, runner: Runner, limit = runner.registration.slots, busy?: Set<string>, local = false): Promise<{ job: RunnerJob; lease: string; leaseSeconds: number } | null> {
  await db.query('UPDATE runners SET last_seen=now() WHERE id=$1', [runner.id]);
  await reap(db);
  if (await runnerPaused(db, runner.id)) return null;
  const unavailable = busy ?? new Set(await occupied(db));
  // Skip busy employees in SQL so one blocked role cannot stall independent work.
  const params = [runner.id, limit, ...unavailable];
  const available = unavailable.size ? `AND COALESCE(j.input->'employee'->>'id', '') NOT IN (
    ${Array.from(unavailable, (_, index) => '$' + (index + 3)).join(',')}
  )` : '';
  const { rows: [j] } = await db.query<Job>(`
    SELECT j.* FROM jobs j JOIN projects p ON p.id=j.project_id
    WHERE j.runner_id=$1 AND j.status='queued' AND j.generation=p.generation AND ${canDispatch}
      AND (p.phase IN ('planning','executing','verifying') OR
        (p.phase='blocked' AND j.mode IN ('implement','review') AND EXISTS (
          SELECT 1 FROM jobs f WHERE f.project_id=p.id AND f.generation=p.generation
            AND f.status='failed' AND f.mode IN ('implement','review')
        )))
      AND ${withinBudget}
      AND NOT EXISTS (SELECT 1 FROM employee_pauses ep
        WHERE CAST(ep.employee_id AS TEXT)=j.input->'employee'->>'id')
      AND (SELECT count(*) FROM jobs WHERE runner_id=$1 AND status='running') < $2
      ${available}
    ORDER BY j.created_at,j.id LIMIT 1
  `, params);
  if (!j) return null;
  const p = await project(db, j.project_id);
  requireCondition(p.setup.runnerIds.includes(runner.id), 'Runner is outside the project scope', 403);
  if (j.input.employee) {
    const reason = restriction(await readPolicy(db, j.input.employee.id), p.setup, j.mode, runner.id);
    if (reason) {
      await fail(db, p, j, reason);
      return null;
    }
  }
  if (j.adapter && !unchangedProvider(p, runner.id, runner.registration, j)) {
    await fail(db, p, j, 'Adapter capabilities changed. Restore the provider configuration or revise the project.');
    return null;
  }
  const expectedManifest = runner.registration.adapters.find(a => a.name === j.adapter)?.manifest;
  const isolated = !!p.setup.direct?.compare;
  const plan = j.input.plan;
  const input = isolated && plan && j.task_id ? { ...j.input, plan: candidatePlan(plan, j.task_id) } : j.input;
  const knowledge = j.adapter && j.input.employee && (j.mode === 'implement' || j.mode === 'review')
    ? await takeWikiGrant(db, p.id, j.id, local) : undefined;
  const lease = token();
  const start = Date.now();
  const deadline = await reserve(db, p, j, start);
  await db.query(`
    UPDATE jobs SET status='running',attempt=attempt+1,lease_hash=$2,lease_until=$3 WHERE id=$1
  `, [j.id, hash(lease), new Date(Math.min(start + leaseSeconds * 1000, deadline ?? Infinity)).toISOString()]);
  await activity(db, p, runner.registration.name + ' started ' + j.label);
  const { name, repository, branch, objective, constraints } = p.setup;
  return { lease, leaseSeconds, job: {
    version: 1, id: j.id, attempt: j.attempt + 1, mode: j.mode, label: j.label, adapter: j.adapter,
    ...(expectedManifest ? { expectedManifest } : {}),
    ...(!isolated && j.adapter && expectedManifest?.discussion !== 'snapshot' ? { liveDiscussion: true as const } : {}),
    project: { id: p.id, generation: p.generation, base: p.base, name, repository, branch, objective, constraints },
    input: { ...jobInput.parse({ ...input, decisions: isolated ? [] : p.decisions,
      discussion: !isolated && j.adapter ? await posts(db, p.id, 24) : undefined }),
      ...(knowledge ? { knowledge } : {}) },
  } };
}
export async function leasedJob(db: Database, runner: Runner, jobId: string, lease: string) {
  const { rows: [j] } = await db.query<Job>(`
    SELECT j.* FROM jobs j JOIN projects p ON p.id=j.project_id WHERE j.id=$1 AND j.runner_id=$2
      AND lease_hash=$3 AND lease_until>now() AND j.status='running' AND j.generation=p.generation
  `, [jobId, runner.id, hash(lease)]);
  requireCondition(j, 'This attempt no longer owns the job');
  requireCondition(!await runnerPaused(db, runner.id), 'Computer paused. Stop this assignment.');
  requireCondition(!await pausedFor(db, j.project_id, j.generation), 'Company paused. Stop this assignment.');
  const p = await project(db, j.project_id);
  const deadline = await deadlineFor(db, p, j);
  requireCondition(!deadline || deadline > Date.now(), 'Agent time limit reached');
  return { j, p, deadline };
}
export async function heartbeat(db: Database, runner: Runner, jobId: string, lease: string) {
  const { deadline } = await leasedJob(db, runner, jobId, lease);
  const now = Date.now();
  const until = Math.min(now + leaseSeconds * 1000, deadline ?? Infinity);
  requireCondition(until > now, 'Agent time limit reached');
  await db.query("UPDATE jobs SET lease_until=$2 WHERE id=$1", [jobId, new Date(until).toISOString()]);
  await db.query('UPDATE runners SET last_seen=now() WHERE id=$1', [runner.id]);
  return (until - now) / 1000;
}
export async function complete(db: Database, runner: Runner, jobId: string, lease: string,
  completion: { ok: true; result: unknown } | { ok: false; error: string }) {
  const { j, p } = await leasedJob(db, runner, jobId, lease);
  if (!completion.ok) return fail(db, p, j, completion.error);
  const result = completionSchemas[j.mode].parse(completion.result);
  await db.query("UPDATE jobs SET status='done',result=$2,lease_hash=NULL,lease_until=NULL WHERE id=$1", [j.id, result]);
  await activity(db, p, 'Completed ' + j.label);
  await publishResult(db, j, result);

  if (j.mode === 'inspect') {
    const { sha } = completionSchemas.inspect.parse(result);
    await db.query('UPDATE projects SET base=$2 WHERE id=$1', [p.id, sha]);
    if (p.setup.direct) return propose(db, p, directPlan(p.setup));
    const [previous] = await revisions(db, p);
    await lead(db, p, 'delegate', {
      plan: previous?.plan,
      evidence: p.feedback ? [{ mode: 'revise', label: 'Owner revision request', report: p.feedback }] : [],
    });
  } else if (j.mode === 'delegate') {
    const { question, investigations } = completionSchemas.delegate.parse(result);
    if (question) return reviewQuestion(db, p, j, question);
    requireCondition(new Set(investigations.map(item => item.focus)).size === 3, 'Delegate all three investigation areas', 422);
    const roster = await eligible(db, p.setup);
    const ordered = [...roster.filter(r => r.id !== p.setup.lead.runnerId), ...roster.filter(r => r.id === p.setup.lead.runnerId)];
    for (const [idx, focus] of investigations.entries()) {
      const worker = specialist(ordered, 'investigate', ordered[idx % ordered.length]?.id);
      requireCondition(worker, 'No eligible investigation adapter', 422);
      await enqueue(db, p, 'investigate', 'Investigate ' + focus.focus, worker.runner.id, worker.adapter.name, { focus });
    }
  } else if (j.mode === 'investigate') {
    if ((await jobs(db, p)).filter(other => other.mode === 'investigate').every(other => other.status === 'done')) {
      const [previous] = await revisions(db, p);
      const evidence = await collectEvidence(db, p) ?? [];
      if (p.feedback) evidence.push({ mode: 'revise', label: 'Owner revision request', report: p.feedback });
      await lead(db, p, 'draft', { evidence, plan: previous?.plan });
    }
  } else if (j.mode === 'draft' || j.mode === 'revise') {
    const { question, plan } = completionSchemas[j.mode].parse(result);
    if (question) return reviewQuestion(db, p, j, question);
    requireCondition(plan, 'The lead must return a plan or an owner question', 422);
    const roster = await eligible(db, p.setup);
    validatePlan(plan, roster);
    if (j.mode === 'draft') {
      const critic = specialist(roster, 'critique', roster.find(r => r.id !== p.setup.lead.runnerId &&
        r.adapters.some(a => a.modes.includes('critique')))?.id ?? p.setup.lead.runnerId);
      requireCondition(critic, 'No eligible critique adapter', 422);
      await enqueue(db, p, 'critique', 'Critique draft independently', critic.runner.id, critic.adapter.name,
        { plan, evidence: j.input.evidence });
    } else {
      await propose(db, p, plan);
    }
  } else if (j.mode === 'critique') {
    const evidence = await collectEvidence(db, p) ?? [];
    if (p.feedback) evidence.push({ mode: 'revise', label: 'Owner revision request', report: p.feedback });
    await lead(db, p, 'revise', { plan: j.input.plan, evidence });
  } else if (j.mode === 'implement' || j.mode === 'review') {
    const approved = (await revisions(db, p)).find(r => r.generation === p.generation && r.approved);
    requireCondition(approved, 'No approved revision');
    const reviewer = await reviewerFor(db, approved.id);
    const worker = j.mode === 'implement' ? j : (await jobs(db, p)).find(other =>
      other.mode === 'implement' && other.task_id === j.task_id && other.status === 'done');
    requireCondition(worker && worker.input.task, 'No matching implementation');
    const commit = completionSchemas.implement.parse(j.mode === 'implement' ? result : worker.result);
    requireCondition(commit.task === j.task_id &&
      commit.ref === 'swarm/' + p.id + '/' + p.generation + '/' + j.task_id + '/' + worker.attempt,
      'Task commit is outside this attempt', 422);
    const author = worker.input.employee?.name ?? worker.input.task.role;
    if (j.mode === 'implement' && reviewer) {
      const held = await queueReviewReceipt(db, p, commit.task, worker.attempt,
        [author + ' submitted ' + commit.task + ' on attempt ' + worker.attempt, 'Commit ' + commit.sha,
          'Next: independent review by ' + reviewer.name].join('\n\n'));
      if (held) await activity(db, p, 'Waiting for GitHub before review of ' + commit.task + ' at ' + commit.sha);
      else await enqueueReview(db, p, approved.plan, worker, commit, reviewer);
      return;
    }
    if (j.mode === 'review') {
      const verdict = completionSchemas.review.parse(result);
      const override = await lastTransfer(db, j.id);
      const assigned = override ?? reviewer;
      requireCondition(reviewer && reviewer.id === j.input.employee?.id && reviewer.id !== worker.input.employee?.id &&
        assigned?.runnerId === j.runner_id && assigned.adapter === j.adapter &&
        (!override || (override.revisionId === approved.id && override.employeeId === reviewer.id && override.sha === commit.sha)),
        'Reviewer does not match the approval', 422);
      requireCondition(verdict.sha === commit.sha && j.input.submission?.ref === commit.ref &&
        j.input.submission.sha === verdict.sha, 'Review does not match the submitted commit', 422);
      requireCondition(verdict.criteria.length === worker.input.task.acceptance.length, 'Review every acceptance criterion', 422);
      const failed = verdict.criteria.flatMap((item, i) => item.passed ? [] : [i + 1]);
      if (p.setup.direct?.compare) {
        const assessment = reviewer.name + (failed.length ? ' rejected ' : ' accepted ') + commit.task + ' at ' + commit.sha +
          (failed.length ? ' · failed criteria ' + failed.join(', ') : '');
        await activity(db, p, assessment);
        await recordReceipt(db, p, commit.task, [assessment, 'Delivery requires exactly one passing submission.'].join('\n\n'));
        return dispatchTasks(db, p, approved);
      }
      if (failed.length) {
        const count = (await jobs(db, p)).filter(other => other.task_id === j.task_id &&
          other.mode === 'review' && other.status === 'done').length;
        const reason = reviewer.name + ' rejected ' + commit.task + ' at ' + commit.sha.slice(0, 12) +
          ' · failed criteria ' + failed.join(', ');
        if (count >= 3) return fail(db, p, j, reason + '. Two repairs exhausted. Request a new revision.');
        const repair = { submission: commit, assessment: { criteria: verdict.criteria } };
        await db.query(`UPDATE jobs SET status='queued',result=NULL,input=$2,losses=0 WHERE id=$1`,
          [worker.id, { ...worker.input, repair }]);
        await activity(db, p, reason + ' · queued repair ' + count + ' of 2');
        return;
      }
      await activity(db, p, reviewer.name + ' accepted ' + commit.task + ' at ' + commit.sha);
    }
    const next = approved.plan.tasks.filter(task => task.dependsOn.includes(commit.task)).map(task => task.role);
    await recordReceipt(db, p, commit.task,
      [author + ' completed ' + commit.task + ' on attempt ' + worker.attempt, 'Commit ' + commit.sha,
        ...(reviewer ? ['Accepted by ' + reviewer.name] : []),
        'Next: ' + (next.join(', ') || 'integrated verification')].join('\n\n'));
    await dispatchTasks(db, p, approved);
  } else {
    const delivery = completionSchemas.deliver.parse(result);
    requireCondition(!j.input.reviewedBase || delivery.base === j.input.reviewedBase, 'Reviewed base changed. Request a new revision.');
    requireCondition(delivery.branch === 'swarm/' + p.id + '/' + p.generation + '/integration',
      'Delivery needs the integration branch for this run', 422);
    const expected = j.input.plan && verificationLabels(j.input.plan);
    requireCondition(expected && expected.length === delivery.checks.length &&
      expected.every((label, index) => label === delivery.checks[index]),
      'Delivery checks do not match the approved plan', 422);
    if (p.setup.repository === 'local') {
      requireCondition(delivery.url === null, 'Local delivery cannot publish a pull request', 422);
    } else {
      const prefix = p.setup.repository.replace(/\.git$/, '') + '/pull/';
      requireCondition(delivery.url?.toLowerCase().startsWith(prefix.toLowerCase()) &&
        /^\d+$/.test(delivery.url.slice(prefix.length)), 'Pull request is outside the project repository', 422);
    }
    await db.query('UPDATE projects SET delivery=$2 WHERE id=$1', [p.id, delivery]);
    await setPhase(db, p, 'delivered');
    await activity(db, p, delivery.url ? 'Verified pull request is ready' : 'Verified local branch is ready');
  }
}
