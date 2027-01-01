import { randomUUID } from 'node:crypto';
import { meetingRoles, type Meeting, type MeetingChange, type MeetingView } from '../shared/meetings.js';
import type { Plan, TownHallMessage } from '../shared/protocol.js';
import type { Phase } from '../shared/views.js';
import type { Database } from './db.js';
import { assignments, reviewerFor } from './employees.js';
import { requireCondition } from './errors.js';
import { ownerActor, savePost } from './town-hall.js';

export const meetingSchema = `
  CREATE TABLE IF NOT EXISTS meetings (
    id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id), number integer NOT NULL,
    record_text text NOT NULL, UNIQUE(project_id,number)
  );
  CREATE TABLE IF NOT EXISTS meeting_posts (
    post_id uuid PRIMARY KEY REFERENCES town_hall_posts(id), meeting_id uuid NOT NULL REFERENCES meetings(id)
  );
`;

type Room = { id: string; generation: number; phase: Phase };
type Revision = { id: string; plan: Plan; generation: number; approved: boolean };

function view(m: Meeting, room: Room): MeetingView {
  return { ...m, state: m.outcome ? m.outcome.type === 'decide' ? 'decided' : 'cancelled'
    : m.generation !== room.generation ? 'superseded'
    : Date.parse(m.deadline) <= Date.now() ? 'expired' : 'open' };
}

export async function meetingHistory(db: Database, room: Room, which: 'all' | 'latest' | number) {
  const single = typeof which === 'number';
  const { rows } = await db.query<{ record_text: string }>(
    'SELECT record_text FROM meetings WHERE project_id=$1' + (single ? ' AND number=$2' : '') +
    ' ORDER BY number DESC' + (which === 'latest' ? ' LIMIT 1' : ''), single ? [room.id, which] : [room.id]);
  return rows.map(row => view(JSON.parse(row.record_text), room));
}

// Called inside the same serialized transaction as the post and activity entry.
async function record(db: Database, room: Room, m: Meeting, postId: string) {
  m.version++;
  const { state: _, ...stored } = view(m, room);
  await db.query(`INSERT INTO meetings(id,project_id,number,record_text) VALUES ($1,$2,$3,$4)
    ON CONFLICT (id) DO UPDATE SET record_text=excluded.record_text`,
  [m.id, room.id, m.number, JSON.stringify(stored)]);
  await db.query('INSERT INTO meeting_posts(post_id,meeting_id) VALUES ($1,$2)', [postId, m.id]);
}

async function promptRound(db: Database, room: Room, m: Meeting, prompt: string) {
  const round = m.rounds.length + 1;
  const text = [
    'Meeting #' + m.number + ' · Round ' + round + '/' + m.roundLimit + ' · Replies until ' + m.deadline,
    'Invited roles: ' + m.participants.map(p => p.id).join(', '),
    'Agenda: ' + m.agenda, 'Expected artifact: ' + m.artifact,
    ...(round > 1 ? ['Question: ' + prompt] : []),
    'Invited roles may reply once to this post within their existing assignment. No changes to approved scope.',
  ].join('\n');
  const postId = await savePost(db, room.id, room.generation, ownerActor, { text });
  m.rounds.push({ postId, prompt, replies: [] });
  await record(db, room, m, postId);
  return 'Owner opened meeting #' + m.number + ' round ' + round;
}

export async function changeMeeting(db: Database, room: Room, revision: Revision | undefined, change: MeetingChange) {
  const [last] = await meetingHistory(db, room, 'latest');
  requireCondition(revision?.approved && revision.generation === room.generation, 'An approved current plan is required.');
  const working = room.phase === 'executing' || room.phase === 'blocked';
  if (change.type === 'start') {
    requireCondition(working && revision.id === change.revisionId, 'The project or approved plan has changed.');
    requireCondition(change.previous === (last?.number ?? 0) && (!last || !!last.outcome || last.state === 'superseded'),
      'Review the latest meeting before starting another.');
    const available = meetingRoles(revision.plan, await assignments(db, revision.id), await reviewerFor(db, revision.id));
    const participants = available.filter(p => change.roles.includes(p.id));
    requireCondition(participants.length === change.roles.length, 'Select roles from this plan.', 422);
    const now = Date.now();
    return promptRound(db, room, { id: randomUUID(), number: change.previous + 1, version: 0,
      generation: room.generation, revisionId: revision.id, agenda: change.agenda, artifact: change.artifact, participants,
      roundLimit: change.rounds, rounds: [], startedAt: new Date(now).toISOString(),
      deadline: new Date(now + change.minutes * 60_000).toISOString() }, change.agenda);
  }
  requireCondition(last && last.id === change.meetingId && last.version === change.version &&
    !last.outcome && last.revisionId === revision.id, 'Meeting changed. Review the latest replies before continuing.');
  if (change.type === 'next') {
    requireCondition(working && last.state === 'open' && last.rounds.length < last.roundLimit,
      'This meeting cannot accept another round.');
    return promptRound(db, room, last, change.prompt);
  }
  let outcome: Meeting['outcome'];
  const close = { closedAt: new Date().toISOString(), postId: randomUUID() };
  let text: string;
  if (change.type === 'cancel') {
    outcome = { ...close, type: 'cancel', reason: change.reason };
    text = 'Cancelled · ' + change.reason;
  } else {
    const person = last.participants.find(p => p.id === change.responsible);
    const task = revision.plan.tasks.find(t => t.id === change.task);
    requireCondition(person && task, 'Select a participant and an approved follow-up task.', 422);
    const { decision, dissent, evidence } = change;
    outcome = { ...close, type: 'decide', decision, dissent, evidence, responsible: person.id,
      task: task.id, taskTitle: task.title };
    text = ['Decision: ' + decision, 'Dissent: ' + dissent, 'Evidence: ' + evidence,
      'Follow-up: ' + person.name + ' · ' + task.title + ' (approved scope unchanged)'].join('\n');
  }
  last.outcome = outcome;
  await savePost(db, room.id, room.generation, ownerActor, { text: 'Meeting #' + last.number + ' · ' + text }, close.postId);
  await record(db, room, last, close.postId);
  return 'Owner ' + (change.type === 'cancel' ? 'cancelled' : 'recorded a decision for') + ' meeting #' + last.number;
}

export async function meetingReply(db: Database, room: Room, message: TownHallMessage,
  agent?: { role: string; author: string; jobId: string }) {
  if (!message.replyTo) return;
  const { rows: [row] } = await db.query<{ record_text: string }>(`
    SELECT m.record_text FROM meetings m JOIN meeting_posts p ON p.meeting_id=m.id
    WHERE m.project_id=$1 AND p.post_id=$2`, [room.id, message.replyTo]);
  if (!row) return;
  const m: Meeting = JSON.parse(row.record_text);
  const round = m.rounds.at(-1)!;
  requireCondition(view(m, room).state === 'open' && round.postId === message.replyTo,
    'Reply only to the current open round.');
  requireCondition(agent && m.participants.some(p => p.id === agent.role), 'Only invited roles may reply.', 403);
  requireCondition(!round.replies.some(r => r.role === agent.role), 'This role has already replied in this round.');
  return async (postId: string) => {
    round.replies.push({ ...agent, postId, text: message.text, createdAt: new Date().toISOString() });
    await record(db, room, m, postId);
  };
}
