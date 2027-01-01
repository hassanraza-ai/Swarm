import { z } from 'zod';
import { id } from './protocol.js';

const note = z.string().trim().min(1).max(800);
const role = z.string().min(1).max(40);
const current = { meetingId: id, version: z.number().int().positive() };
export const meetingChange = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), revisionId: id, previous: z.number().int().nonnegative(),
    agenda: note, artifact: z.string().trim().min(1).max(240),
    roles: z.array(role).min(1).max(6).refine(items => new Set(items).size === items.length),
    rounds: z.number().int().min(1).max(3), minutes: z.number().int().min(1).max(60) }),
  z.strictObject({ type: z.literal('next'), ...current, prompt: note }),
  z.strictObject({ type: z.literal('decide'), ...current, decision: note, dissent: note,
    evidence: note, responsible: role, task: role }),
  z.strictObject({ type: z.literal('cancel'), ...current, reason: note }),
]);
export type MeetingChange = z.infer<typeof meetingChange>;
