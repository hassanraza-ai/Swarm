import type { ControlPreview, RoomImpact } from '../shared/impact.js';
import type { CardSummary } from '../shared/cards.js';
import type { CompanyControl, ProjectSummary } from '../shared/views.js';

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

export function commandText(query: string) {
  const text = normalize(query).trim().replace(/\s+/g, ' ');
  if (text.startsWith('>')) return text.slice(1).trimStart();
  if (/^(pause all except( |$)|pause company$|resume company$|pause all rooms$|resume all rooms$)/.test(text)) return text;
}

export const runKey = (room: Pick<RoomImpact, 'id' | 'generation'>) => room.id + '/' + room.generation;

export function selectableRuns(plan?: ControlPreview) {
  return plan?.selective
    ? plan.rooms.filter(r => r.jobs.length || r.threads.some(t => t.generation === r.generation)) : [];
}

export type DispatchCommand = { action: 'pause' | 'resume'; label: string; run?: string; detail?: string };

const except = 'pause all except';
export const needsRuns = (text: string) => except.startsWith(text) || text.startsWith(except + ' ');

export function dispatchCommands(text: string, state: CompanyControl, plan?: ControlPreview) {
  const commands: DispatchCommand[] = [];
  const matches = (name: string) => name.startsWith(text);
  if ((!state.paused || state.keep) && (matches('pause all rooms') || matches('pause company')))
    commands.push({ action: 'pause', label: 'Pause all rooms' });
  if (state.paused && (matches('resume all rooms') || matches('resume company')))
    commands.push({ action: 'resume', label: 'Resume all rooms' });

  if (state.paused || plan?.version !== state.version || plan.paused || !needsRuns(text)) return commands;
  const terms = text.slice(except.length).trim().split(/\s+/);
  for (const room of selectableRuns(plan)) {
    const name = normalize(room.name + ' ' + room.id);
    if (terms.every(term => name.includes(term))) {
      commands.push({ action: 'pause', label: 'Pause all except ' + room.name, run: runKey(room),
        detail: 'Run ' + room.generation + ' · ' + room.id.slice(0, 8) });
    }
  }
  return commands;
}
