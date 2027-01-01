import { roomCards } from './cards.js';
import type { Checkpoint } from './history.js';
import type { ProjectView } from './views.js';

// A checkpoint can lead to a live card, never a retry command. An attempt
// number alone is not unique after a transfer, new review or project rerun.
export function recoveryLinks(view: ProjectView, generation: number, frame: Checkpoint) {
  const links = new Map<string, string>();
  const { project } = view;
  const revision = view.revisions.find(item => item.generation === generation);
  if (project.generation !== generation || project.phase !== 'blocked' || frame.phase !== 'blocked' ||
    !revision?.approved || !frame.revision?.approved || revision.number !== frame.revision.number ||
    !project.base || project.base !== frame.base) return links;
  const recorded = new Map(frame.jobs.map(job => [job.id, job]));
  for (const card of roomCards(view)) {
    const job = card.job;
    if (!job || job.status !== 'failed' || job.attempt < 1) continue;
    const prior = recorded.get(job.id);
    if (prior?.status === 'failed' && prior.taskId === card.task.id && prior.mode === job.mode &&
      prior.runnerId === job.runnerId && prior.adapter === job.adapter && prior.attempt === job.attempt) {
      links.set(job.id, card.key);
    }
  }
  return links;
}
