import type { DailyDigest, DigestRoom } from '../shared/digest.js';
import { addUsage } from '../shared/staff-usage.js';
import type { Phase } from '../shared/views.js';
import type { Database } from './db.js';
import { windowUsage } from './usage.js';

type Frame = { project: string; generation: number; created_at: Date; phase: Phase | null };
type State = { phase: Phase | null; at: number; generation: number };

export class Digest {
  private readonly start: number;
  private readonly data: DailyDigest;

  constructor(private readonly end = Date.now()) {
    this.start = end - 86400000;
    this.data = { start: new Date(this.start).toISOString(), end: new Date(end).toISOString(),
      used: 0, repeats: 0, rooms: [] };
  }

  async include(db: Database, local: boolean) {
    const { rows } = await db.query<Pick<DigestRoom, 'id' | 'generation' | 'phase' | 'name'> & {
      cap: string | number | null; used: string | number; waiting: string | number;
    }>(`SELECT p.id,p.generation,p.phase,p.setup->>'name' AS name,p.setup->'limits'->>'attempts' AS cap,
        (SELECT count(*) FROM agent_attempts a WHERE a.project_id=p.id AND a.generation=p.generation) AS used,
        (SELECT count(*) FROM jobs j WHERE j.project_id=p.id AND j.generation=p.generation
         AND j.adapter IS NOT NULL AND j.status='queued') AS waiting
      FROM projects p`);
    const rooms = new Map<string, DigestRoom>();
    for (const { id, generation, name, phase, cap, used, waiting } of rows) {
      const budget = (phase === 'planning' || phase === 'executing') && cap != null && Number(used) >= Number(cap) && Number(waiting) > 0;
      const decision = phase === 'owner_input' ? 'answer' : phase === 'review' ? 'approve' : phase === 'blocked'
        ? 'unblock' : budget ? 'budget' : undefined;
      rooms.set(id, { id, generation, name, phase, decision, tracked: cap != null, incomplete: false,
        used: 0, repeats: 0, deliveries: 0, accepted: 0, blockedMs: 0 });
    }
    const bounds = [this.data.start, this.data.end];
    // The last event before the window establishes the opening phase. Use
    // transaction boundaries so simultaneous events never multiply a delivery.
    const frames = await db.query<Frame>(`SELECT e.project_id AS project,e.generation,e.created_at,
        ${local ? 'f.snapshot' : 'CAST(f.snapshot AS jsonb)'}->>'phase' AS phase
      FROM events e LEFT JOIN event_checkpoints c ON c.event_id=e.id
      LEFT JOIN event_checkpoints f ON f.event_id=c.frame_id
      WHERE (c.boundary=e.id OR c.event_id IS NULL) AND e.created_at<=$2
        AND (e.created_at>=$1 OR e.id IN (
          SELECT (SELECT x.id FROM events x WHERE x.project_id=p.id AND x.created_at<$1 ORDER BY x.id DESC LIMIT 1) FROM projects p))
      ORDER BY e.project_id,e.id`, bounds);
    const states = new Map<string, State>();
    const delivered = new Set<string>();
    for (const { project, generation, created_at, phase } of frames.rows) {
      const room = rooms.get(project)!;
      const previous = states.get(project);
      const time = created_at.getTime();
      const at = Math.max(time, previous?.at ?? this.start);
      if (previous?.phase === 'blocked') room.blockedMs += at - previous.at;
      const key = project + '/' + generation;
      if (phase === 'delivered' && !delivered.has(key)) {
        if (time >= this.start) room.deliveries++;
        delivered.add(key);
      }
      if (!phase || (previous && previous.at > time && time >= this.start)) room.incomplete = true;
      states.set(project, { at, phase, generation });
    }
    const accepted = await db.query<{ id: string; amount: string | number }>(
      'SELECT project_id AS id,count(*) AS amount FROM deliverable_revisions WHERE accepted_at>=$1 AND accepted_at<=$2 GROUP BY project_id',
      bounds);
    for (const row of accepted.rows) rooms.get(row.id)!.accepted = Number(row.amount);
    for (const { project, ...usage } of await windowUsage(db, bounds)) {
      addUsage(rooms.get(project)!, usage);
      addUsage(this.data, usage);
    }
    for (const room of rooms.values()) {
      const state = states.get(room.id);
      if (state?.phase === 'blocked') room.blockedMs += this.end - state.at;
      if (state?.phase !== room.phase || state.generation !== room.generation) room.incomplete = true;
      this.data.rooms.push(room);
    }
  }

  result() {
    this.data.rooms.sort((a, b) => Number(!!b.decision) - Number(!!a.decision) ||
      b.blockedMs - a.blockedMs || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return this.data;
  }
}
