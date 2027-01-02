import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id, projectSetup } from '../shared/protocol.js';
import type { Routine, RoutineView } from '../shared/routines.js';
import type { ProjectView } from '../shared/views.js';
import type { Database } from './db.js';
import { directory } from './employees.js';
import { dispatchState } from './control.js';
import { HttpError, requireCondition } from './errors.js';
import { appendEvent } from './history.js';
import { runnerPaused } from './runner-control.js';
import { hash, requestRevision } from './workflow.js';

// Scheduling authority belongs to the workspace catalog. A portable .swarm
// package contains the history but cannot register timers when opened.
export const routineSchema = `
  CREATE TABLE IF NOT EXISTS recurring_work (
    project_id uuid PRIMARY KEY, version uuid NOT NULL, generation integer NOT NULL,
    days integer NOT NULL, remaining integer NOT NULL, due text NOT NULL, state text NOT NULL, scope_hash text NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recurring_due ON recurring_work(state,due);
`;
const base = { generation: z.number().int().positive() };
export const routineChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('schedule'), ...base, version: id.nullable(), days: z.union([z.literal(1), z.literal(7)]),
    remaining: z.number().int().min(1).max(30), due: z.iso.datetime(), confirm: z.literal(true) }),
  z.strictObject({ action: z.literal('stop'), ...base, version: id }),
]);
const day = 86_400_000;
const table = (local: boolean) => local ? 'catalog.recurring_work' : 'recurring_work';

async function current(db: Database, project: string, local: boolean) {
  const { rows: [room] } = await db.query<Pick<ProjectView['project'], 'generation' | 'phase' | 'delivery' | 'setup'>>(
    'SELECT setup,generation,phase,delivery FROM projects WHERE id=$1', [project]);
  requireCondition(room, 'Project not found', 404);
  const { rows: [stored] } = await db.query<Routine & { scope_hash: string }>(
    `SELECT version,generation,days,remaining,due,state,scope_hash FROM ${table(local)}
    WHERE project_id=$1`, [project]);
  // Bind the recurrence to the reviewed inputs, including attempt limits.
  // An owner may raise the current budget without widening future runs.
  const scope = room.setup.direct ? hash(JSON.stringify(projectSetup.parse(room.setup))) : '';
  let routine: Routine | undefined;
  let changed = false;
  if (stored) {
    const { scope_hash, ...row } = stored;
    changed = row.state === 'active' && (row.generation !== room.generation ||
      room.phase === 'cancelled' || scope_hash !== scope);
    routine = changed ? { ...row, state: 'changed' } : row;
  }
  const eligible = !!(room.setup.direct && room.setup.limits && room.phase === 'delivered' &&
    (room.delivery?.url || room.delivery?.applied));
  return { room, changed, scope, view: { eligible, generation: room.generation, routine } };
}

export async function readRoutine(db: Database, project: string, local: boolean): Promise<RoutineView> {
  return (await current(db, project, local)).view;
}

export async function changeRoutine(db: Database, project: string, local: boolean,
  change: z.infer<typeof routineChange>, now = Date.now()) {
  const { room, scope, view: { generation, eligible, routine } } = await current(db, project, local);
  requireCondition(generation === change.generation && (routine?.version ?? null) === change.version,
    'The schedule or run changed. Refresh and try again.');
  if (change.action === 'stop') {
    requireCondition(routine?.state === 'active', 'No active schedule.');
    await db.query(`UPDATE ${table(local)} SET state='stopped',version=$2 WHERE project_id=$1`, [project, randomUUID()]);
    await appendEvent(db, project, generation, 'Owner stopped future proposals. Current work is unchanged.');
  } else {
    requireCondition(eligible && routine?.state !== 'active', 'Finish the current direct run and stop any active schedule.');
    const retired = (await directory(db)).some(person => person.retired &&
      (person.id === room.setup.direct?.employeeId || person.id === room.setup.direct?.compare?.employeeId));
    requireCondition(!retired, 'Change the retired assignee before scheduling future work.');
    const date = Date.parse(change.due);
    requireCondition(date > now && date <= now + 366 * day, 'Choose a future start within one year.', 422);
    const due = new Date(date).toISOString();
    await db.query(`INSERT INTO ${table(local)}(project_id,version,generation,days,remaining,due,state,scope_hash)
      VALUES($1,$2,$3,$4,$5,$6,'active',$7) ON CONFLICT(project_id) DO UPDATE SET
      version=$2,generation=$3,days=$4,remaining=$5,due=$6,state='active',scope_hash=$7`,
    [project, randomUUID(), generation, change.days, change.remaining, due, scope]);
    await appendEvent(db, project, generation, 'Owner scheduled ' + change.remaining +
      (change.days === 1 ? ' daily' : ' weekly') + ' proposals from ' + due + '. Each needs fresh approval.');
  }
  return readRoutine(db, project, local);
}

export async function dueProjects(db: Database, now: number) {
  const { rows } = await db.query<{ project_id: string }>(
    "SELECT project_id FROM recurring_work WHERE state='active' AND due<=$1 ORDER BY due,project_id",
    [new Date(now).toISOString()]);
  return rows.map(row => row.project_id);
}

// Re-read after taking the same transaction lock used by owner commands.
// The new generation and the next due instant must commit together.
export async function advanceRoutine(db: Database, project: string, local: boolean, now: number) {
  const { room, changed, view: { routine, eligible } } = await current(db, project, local);
  if (!routine || Date.parse(routine.due) > now) return;
  const stop = async (state: 'changed' | 'unavailable') => {
    await db.query(`UPDATE ${table(local)} SET state=$2,version=$3 WHERE project_id=$1`, [project, state, randomUUID()]);
    await appendEvent(db, project, room.generation, 'Recurring proposals stopped. Check the run, employee and computer before scheduling again.');
  };
  if (changed) return stop('changed');
  if (!eligible || routine.state !== 'active' || (await dispatchState(db)).paused) return;
  const setup = projectSetup.parse(room.setup);
  if (await runnerPaused(db, setup.lead.runnerId)) return;
  const person = (await directory(db)).find(person => person.id === setup.direct!.employeeId);
  if (person?.paused) return;
  try {
    await db.query('SAVEPOINT recurring_proposal');
    await requestRevision(db, project, 'Recurring proposal due ' + routine.due, setup, true);
    await db.query('RELEASE SAVEPOINT recurring_proposal');
  } catch (error) {
    if (!(error instanceof HttpError) || ![403, 409, 422].includes(error.status)) throw error;
    await db.query('ROLLBACK TO SAVEPOINT recurring_proposal');
    await db.query('RELEASE SAVEPOINT recurring_proposal');
    return stop('unavailable');
  }
  const period = routine.days * day;
  const due = Date.parse(routine.due);
  // Coalesce missed dates into one proposal and retain the UTC cadence.
  const next = new Date(due + (Math.floor((now - due) / period) + 1) * period);
  await db.query(`UPDATE ${table(local)} SET version=$2,generation=generation+1,remaining=remaining-1,
    due=$3,state=$4 WHERE project_id=$1`, [project, randomUUID(), next.toISOString(),
    routine.remaining === 1 ? 'finished' : 'active']);
}
