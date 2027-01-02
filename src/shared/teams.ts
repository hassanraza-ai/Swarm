import { z } from 'zod';
import { id, staffing } from './protocol.js';

// Keep the payload independent of any project, plan, provider or source role title.
export const teamDraft = z.strictObject({
  name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),
  members: z.array(id).min(1).max(24),
  reviewerId: id.nullable(),
}).refine(({ members, reviewerId }) => new Set(members).size === members.length &&
  (!reviewerId || !members.includes(reviewerId)), 'Select distinct members and a separate reviewer.');
export type TeamDraft = z.infer<typeof teamDraft>;
export type TeamTemplate = TeamDraft & { id: string };
export const teamMapping = z.strictObject({
  templateId: id, revisionId: id,
  people: staffing.element.strict().array().min(1).max(24),
  // Omitting this field retains the complete-roster check for older clients.
  unassigned: z.array(id).min(1).max(23).optional(),
});
export type TeamMapping = z.infer<typeof teamMapping>;
export type TeamPreview = Pick<TeamMapping, 'revisionId' | 'people'> & Pick<TeamDraft, 'reviewerId'>;
