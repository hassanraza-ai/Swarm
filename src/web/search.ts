import type { CardSummary } from '../shared/cards.js';
import type { ProjectSummary } from '../shared/views.js';

const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
const limit = 40;

export function searchRooms(projects: Pick<ProjectSummary, 'id' | 'name'>[], cards: CardSummary[], query: string) {
  const text = normalize(query.trim());
  const terms = text.split(/\s+/);
  const matches = (value: string) => terms.every(term => value.includes(term));
  const rooms = projects.filter(project => matches(normalize(project.name)));
  // The roster and the board are independent snapshots. Never expose an
  // orphaned task (including a project removed since the last board poll).
  const visible = new Map(projects.map(project => [project.id, project.name]));
  const hits = text ? cards.flatMap(card => {
    const project = visible.get(card.projectId);
    if (project === undefined) return [];
    const taskId = card.key.split('/')[1];
    const title = normalize(card.title);
    const fields = [title, taskId, card.role, card.employeeName, project, card.state];
    if (!matches(normalize(fields.join(' ')))) return [];
    const rank = title === text || taskId === text ? 0 : title.startsWith(text) ? 1 : matches(title) ? 2 : 3;
    return [{ card, project, rank }];
  }).sort((a, b) => a.rank - b.rank || b.card.impact - a.card.impact ||
    a.card.title.localeCompare(b.card.title) || a.card.projectId.localeCompare(b.card.projectId) ||
    a.card.key.localeCompare(b.card.key)) : [];
  return { rooms, tasks: hits.slice(0, limit), total: hits.length };
}
