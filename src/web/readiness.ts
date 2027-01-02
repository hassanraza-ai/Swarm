import type { RunnerView } from '../shared/views.js';

export function available(runner: RunnerView, now: number) {
  const age = now - Date.parse(runner.lastSeen);
  return !runner.revoked && !runner.control?.paused && age >= -60000 && age < 60000 && !!runner.timed;
}

// Match checkSetup's managed workflow. The lead modes must be available
// together on a single adapter. Other stages can run on different PCs.
export function managedGaps(runners: RunnerView[]): string[] {
  const adapters = runners.flatMap(pc => pc.adapters);
  const missing = [];
  if (!runners.some(pc => pc.publisher)) missing.push('a publishing computer');
  if (!adapters.some(a => a.modes.includes('delegate') && a.modes.includes('draft') && a.modes.includes('revise'))) {
    missing.push('one lead adapter with delegate, draft and revise');
  }
  for (const mode of ['investigate', 'critique', 'implement'] as const) {
    if (!adapters.some(a => a.modes.includes(mode))) missing.push(mode);
  }
  return missing;
}

export function readiness(runners: RunnerView[], now: number) {
  const enrolled = runners.filter(pc => !pc.revoked);
  const ready = enrolled.filter(pc => available(pc, now));
  const gaps = managedGaps(ready);
  const reasons = [];
  if (!enrolled.length) reasons.push('Pair a trusted computer to run your agents.');
  else {
    if (enrolled.some(pc => !pc.timed)) reasons.push('Update older runners and pair them again for timed work.');
    if (enrolled.some(pc => pc.control?.paused)) reasons.push('Check paused computers in Runners.');
    if (enrolled.some(pc => pc.timed && !pc.control?.paused && !available(pc, now))) {
      reasons.push('Start the runner on each offline computer you need.');
    }
    if (ready.length && gaps.length) reasons.push('Managed planning still needs ' + gaps.join(', ') + '.');
  }
  return { count: ready.length, managed: !gaps.length, direct: ready.some(pc => pc.publisher) &&
    ready.some(pc => pc.adapters.some(adapter => adapter.modes.includes('implement'))), reasons };
}
