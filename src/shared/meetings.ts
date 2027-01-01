import type { Plan } from './protocol.js';
export type { MeetingChange } from './meeting-change.js';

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
