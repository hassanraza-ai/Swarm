import { z } from 'zod';
import { id, type Plan } from './protocol.js';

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

export function meetingRoles(plan: Plan, people?: { roleId: string; name: string }[], reviewer?: { name: string }) {
  const roles = plan.roles.filter(role => plan.tasks.some(task => task.role === role.id)).map(role => {
    const person = people?.find(item => item.roleId === role.id);
    return { id: role.id, name: person ? person.name + ' · ' + role.title : role.title };
  });
  if (reviewer) roles.push({ id: '$reviewer', name: reviewer.name + ' · Task reviewer' });
  return roles;
}

export interface Meeting {
  id: string; number: number; version: number; revisionId: string; generation: number;
  agenda: string; artifact: string; participants: ReturnType<typeof meetingRoles>;
  roundLimit: number; startedAt: string; deadline: string;
  rounds: { postId: string; prompt: string; replies: {
    role: string; author: string; postId: string; jobId: string; text: string; createdAt: string;
  }[] }[];
  outcome?: { postId: string; closedAt: string } & (
    { type: 'cancel'; reason: string } | { type: 'decide'; decision: string; dissent: string;
      evidence: string; responsible: string; task: string; taskTitle: string });
}
export type MeetingView = Meeting & { state: 'open' | 'expired' | 'superseded' | 'decided' | 'cancelled' };
