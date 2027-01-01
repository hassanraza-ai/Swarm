import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

// A hint to reread authorized views. No event bodies or project identifiers
// travel on the fast path. A restarted desktop gets a new marker.
export class LocalActivity {
  private marker = randomUUID();
  get current() { return this.marker; }
  changed() { this.marker = randomUUID(); }
}

// PostgreSQL writers allocate event IDs under the workflow transaction lock.
// Use the primary key index so all coordinator processes see the same marker,
// without scanning rooms or keeping a connection open per browser.
export async function sharedActivity(db: Pool) {
  const { rows: [event] } = await db.query<{ id: string; project_id: string }>(
    'SELECT id, project_id FROM events ORDER BY id DESC LIMIT 1');
  return createHash('sha256').update(event ? event.project_id + '/' + event.id : 'empty').digest('hex');
}
