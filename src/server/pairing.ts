import { randomBytes, randomUUID } from 'node:crypto';
import { runnerRegistration, type Registration } from '../shared/protocol.js';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';
import { hash, token } from './workflow.js';

export const pairingSchema = `
  CREATE TABLE IF NOT EXISTS device_pairings (
    id uuid PRIMARY KEY, code_hash text UNIQUE NOT NULL, token_hash text UNIQUE NOT NULL,
    capabilities text NOT NULL, expires_at timestamptz NOT NULL, decision text NOT NULL
  );
`;

export async function requestPairing(db: Database, registration: Registration) {
  const code = randomBytes(6).toString('hex').toUpperCase();
  const proof = token();
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  await db.query('DELETE FROM device_pairings WHERE expires_at<=now()');
  const count = await db.query('SELECT count(*) AS n FROM device_pairings');
  requireCondition(Number(count.rows[0].n) < 128, 'Too many pairing requests. Try again later.', 429);
  await db.query(`INSERT INTO device_pairings(id,code_hash,token_hash,capabilities,expires_at,decision)
    VALUES($1,$2,$3,$4,$5,'pending')`, [randomUUID(), hash(code), hash(proof), JSON.stringify(registration), expiresAt]);
  return { code, proof, expiresAt };
}

export async function previewPairing(db: Database, code: string) {
  const { rows: [pair] } = await db.query<{ id: string; capabilities: string; expires_at: Date }>(
    "SELECT id,capabilities,expires_at FROM device_pairings WHERE code_hash=$1 AND expires_at>now() AND decision='pending'",
    [hash(code)]);
  requireCondition(pair, 'Pairing code is invalid or expired.', 404);
  return { id: pair.id, registration: runnerRegistration.parse(JSON.parse(pair.capabilities)), expiresAt: pair.expires_at };
}

export async function decidePairing(db: Database, id: string, approve: boolean) {
  const changed = await db.query(`UPDATE device_pairings SET decision=$2
    WHERE id=$1 AND expires_at>now() AND decision='pending'`, [id, approve ? 'approved' : 'declined']);
  requireCondition(changed.rowCount, 'Pairing has expired or was already decided.');
}

// The secret is issued directly to the initiating CLI. The browser only sees
// the comparison code and request ID. Repeated confirmation is idempotent.
export async function confirmPairing(db: Database, proof: string) {
  const digest = hash(proof);
  const { rows: [pair] } = await db.query<{ id: string; decision: string; capabilities: string }>(
    'SELECT id,decision,capabilities FROM device_pairings WHERE token_hash=$1 AND expires_at>now()', [digest]);
  requireCondition(pair, 'Pairing request is invalid or expired.', 401);
  requireCondition(pair.decision !== 'declined', 'The owner declined this pairing.', 403);
  if (pair.decision === 'pending') return { status: 'pending' };
  if (pair.decision === 'approved') {
    const registration = runnerRegistration.parse(JSON.parse(pair.capabilities));
    await db.query('INSERT INTO runners(id,token_hash,registration,last_seen) VALUES($1,$2,$3,$4)',
      [pair.id, digest, registration, new Date(0).toISOString()]);
    await db.query("UPDATE device_pairings SET decision='paired' WHERE id=$1", [pair.id]);
  } else {
    const valid = await db.query('SELECT id FROM runners WHERE id=$1 AND token_hash=$2 AND NOT revoked', [pair.id, digest]);
    requireCondition(valid.rowCount, 'This device has been revoked.', 403);
  }
  return { status: 'paired', id: pair.id };
}
