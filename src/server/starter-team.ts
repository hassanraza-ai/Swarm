import { z } from 'zod';
import { hiringOrder, type StarterTeam } from '../shared/starter-team.js';
import { teamDraft } from '../shared/teams.js';
import { hireProfile, type Employee } from '../shared/protocol.js';
import type { Database } from './db.js';
import { hire } from './employees.js';
import { HttpError } from './errors.js';
import { saveTeam } from './teams.js';

const link = z.number().int().nonnegative().nullable();
const field = hireProfile.shape.name.regex(/^[^\x00-\x1f\x7f]+$/);
export const starterRequest = z.strictObject({
  name: teamDraft.shape.name,
  positions: z.array(z.strictObject({ name: field, title: field, manager: link })).min(1).max(24),
  reviewer: link,
  confirm: z.literal(true),
});

// Called in the same catalog transaction as ordinary hires. A conflicting
// template name or failed insert rolls back every employee and reporting link.
export async function createStarterTeam(db: Database, draft: StarterTeam) {
  const order = hiringOrder(draft);
  if (typeof order === 'string') throw new HttpError(422, order);
  const people: Employee[] = [];
  for (const index of order) {
    const { name, title, manager } = draft.positions[index];
    people[index] = await hire(db, { name, title, managerId: manager === null ? null : people[manager].id });
  }
  return saveTeam(db, {
    name: draft.name,
    members: people.filter((_, i) => i !== draft.reviewer).map(person => person.id),
    reviewerId: draft.reviewer === null ? null : people[draft.reviewer].id,
  });
}
