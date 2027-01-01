import { kept } from '../shared/impact.js';
import type { CardSummary } from '../shared/cards.js';
import type { CompanyControl, ProjectSummary, RunnerView } from '../shared/views.js';

export const zoneSize = 4;
type Contact = Pick<RunnerView, 'id' | 'revoked' | 'lastSeen' | 'control'>;

export function floorRooms(order: string[], projects: ProjectSummary[], cards: CardSummary[] | undefined,
  runners: Contact[], paused: boolean, now = Date.now(), keep?: CompanyControl['keep']) {
  const visible = new Map(projects.map(project => [project.id, project]));
  const online = new Set(runners.filter(r => !r.revoked && now - Date.parse(r.lastSeen) < 60000).map(r => r.id));
  const suspended = new Set(runners.filter(r => r.control?.paused).map(r => r.id));
  const byRoom = new Map<string, CardSummary[]>();
  for (const card of cards ?? []) {
    if (!visible.has(card.projectId)) continue;
    const list = byRoom.get(card.projectId) ?? [];
    list.push(card);
    byRoom.set(card.projectId, list);
  }
  // Tab order survives activity resorting. Never use names or array indices
  // as identifiers when opening a room or a particular revision's task.
  return order.flatMap(id => {
    const project = visible.get(id);
    if (!project) return [];
    const tasks = byRoom.get(id) ?? [];
    const active = tasks.filter(card => card.state === 'running');
    const onHold = paused && !kept({ keep }, project);
    const staffed = onHold || !['blocked', 'executing'].includes(project.phase) ? [] :
      active.filter(card => online.has(card.runnerId) && !suspended.has(card.runnerId));
    const priority = (card: CardSummary) => card.state === 'failed' ? 0 : card.state === 'running' ? 1 :
      ['paused', 'budget', 'held'].includes(card.state) ? 2 : card.state === 'done' || card.state === 'cancelled' ? 4 : 3;
    tasks.sort((a, b) => priority(a) - priority(b) || b.impact - a.impact || a.key.localeCompare(b.key));
    return [{ project, tasks, staffed, onHold, done: tasks.filter(card => card.state === 'done').length,
      silent: active.filter(card => !online.has(card.runnerId)).length }];
  });
}
export type FloorRoom = ReturnType<typeof floorRooms>[number];
