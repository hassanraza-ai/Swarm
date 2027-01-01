import { randomUUID } from 'node:crypto';
import { teamDraft, type TeamTemplate, type TeamDraft } from '../shared/teams.js';
import type { Database } from './db.js';
import { directory } from './employees.js';
import { requireCondition } from './errors.js';

export const templateSchema = `
  CREATE TABLE IF NOT EXISTS team_templates (
    id uuid PRIMARY KEY, label text UNIQUE NOT NULL, roster text NOT NULL
  );`;

async function list(db: Database, id?: string): Promise<TeamTemplate[]> {
  const { rows } = await db.query<{ id: string; roster: string }>(
    'SELECT id,roster FROM team_templates' + (id ? ' WHERE id=$1' : '') + ' ORDER BY label', id ? [id] : []);
  return rows.map(row => ({ id: row.id, ...teamDraft.parse(JSON.parse(row.roster)) }));
}

export const teams = (db: Database) => list(db);

async function active(db: Database, team: TeamDraft) {
  const employees = new Set((await directory(db)).filter(person => !person.paused).map(person => person.id));
  requireCondition(team.members.every(id => employees.has(id)) && (!team.reviewerId || employees.has(team.reviewerId)),
    'A team member is unavailable. Resume them or save a new team.', 422);
}

export async function loadTeam(db: Database, id: string) {
  const [team] = await list(db, id);
  requireCondition(team, 'Team template no longer exists. Refresh the list.', 404);
  await active(db, team);
  return team;
}

export async function saveTeam(db: Database, draft: TeamDraft): Promise<TeamTemplate> {
  const team = teamDraft.parse(draft);
  await active(db, team);
  const id = randomUUID();
  const result = await db.query(
    'INSERT INTO team_templates(id,label,roster) VALUES($1,$2,$3) ON CONFLICT(label) DO NOTHING',
    [id, team.name.normalize('NFKC').toLowerCase(), JSON.stringify(team)]);
  requireCondition(result.rowCount, 'There is already a saved team with this name.');
  return { id, ...team };
}

export async function removeTeam(db: Database, id: string) {
  const result = await db.query('DELETE FROM team_templates WHERE id=$1', [id]);
  requireCondition(result.rowCount, 'Team template no longer exists.', 404);
}
