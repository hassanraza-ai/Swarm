import type { Pool } from 'pg';
import { transaction } from './db.js';
import { advanceRoutine, dueProjects } from './routines.js';

// Use only for independent transactions. Capacity, authorization and pause
// decisions must still fail if any of their required inputs cannot be read.
export async function maintainProjects<T>(projects: Iterable<T>, signal: AbortSignal,
  visit: (project: T) => Promise<void>) {
  let failures = 0;
  for (const project of projects) {
    if (signal.aborted) break;
    try { await visit(project); }
    catch { failures++; }
  }
  // Report partial failure after sibling commits. Driver errors can contain
  // local paths, query text or project data and must stay out of timer logs.
  if (failures) throw new MaintenanceError(failures === 1 ? '1 project check failed.' : failures + ' project checks failed.');
}

class MaintenanceError extends Error {}

export function reportMaintenance(label: string, error: unknown) {
  console.error(label, error instanceof MaintenanceError ? error.message : 'Check workspace storage.');
}

export async function prepareSharedRoutines(pool: Pool, now: number, signal: AbortSignal) {
  const due = await transaction(pool, db => dueProjects(db, now));
  await maintainProjects(due, signal, project => transaction(pool, db => advanceRoutine(db, project, false, now)));
}
