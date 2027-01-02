import { randomBytes, randomUUID } from 'node:crypto';
import express, { type Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { id } from '../shared/protocol.js';
import { transaction } from './db.js';
import { requireCondition } from './errors.js';
import { hash, token } from './workflow.js';

export const phoneSchema = `
  CREATE TABLE IF NOT EXISTS phone_codes (
    code_hash text PRIMARY KEY, issuer text UNIQUE NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS phones (
    id uuid PRIMARY KEY, name text NOT NULL, token_hash text UNIQUE NOT NULL,
    user_id text, login text, expires_at timestamptz NOT NULL
  );
`;

type Identity = { user_id: string | null; login: string | null };
const nativeOrigins = ['https://localhost', 'capacitor://localhost'];

// This router has a separate credential namespace. It never reads owner cookies
// or grants CORS access to the browser, runner or GitHub authentication routes.
export function mountPhones(api: Router, owner: Router, pool: Pool, password: boolean, githubId?: string) {
  const valid = (row?: Identity) => row && (row.user_id ? row.user_id === githubId : password);
  const mobile = express.Router();
  api.use('/phone', mobile);
  mobile.use((req, res, next) => {
    const origin = req.headers.origin;
    requireCondition(origin && nativeOrigins.includes(origin), 'Invalid app origin', 403);
    res.vary('Origin');
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  mobile.post('/connect', async (req, res) => {
    const { name, code } = z.object({
      name: z.string().trim().min(1).max(60), code: z.string().regex(/^[A-F0-9]{20}$/),
    }).parse(req.body);
    const credential = token();
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    await transaction(pool, async db => {
      const { rows: [issuer] } = await db.query<Identity>(`
        SELECT g.user_id, g.login FROM phone_codes c JOIN sessions s ON c.issuer=s.token_hash
        LEFT JOIN github_sessions g ON s.token_hash=g.token_hash
        WHERE c.code_hash=$1 AND c.expires_at>now() AND s.expires_at>now()`, [hash(code)]);
      requireCondition(valid(issuer), 'This code expired or was already used. Generate another code.', 401);
      await db.query('DELETE FROM phone_codes WHERE code_hash=$1', [hash(code)]);
      await db.query('DELETE FROM phones WHERE expires_at<=now()');
      await db.query('INSERT INTO phones(id,name,token_hash,user_id,login,expires_at) VALUES($1,$2,$3,$4,$5,$6)',
        [randomUUID(), name, hash(credential), issuer.user_id, issuer.login, expiresAt]);
    });
    res.status(201).json({ credential, expiresAt });
  });
  mobile.use(async (req, res, next) => {
    const value = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    requireCondition(value, 'Phone sign-in required', 401);
    const { rows: [phone] } = await pool.query<Identity & { id: string }>(
      'SELECT id,user_id,login FROM phones WHERE token_hash=$1 AND expires_at>now()', [hash(value)]);
    requireCondition(valid(phone), 'Phone access expired or revoked', 401);
    res.locals.phone = phone.id;
    res.locals.githubLogin = phone.login;
    next();
  });
  mobile.post('/logout', async (_req, res) => {
    await pool.query('DELETE FROM phones WHERE id=$1', [res.locals.phone]);
    res.json({ ok: true });
  });
  mobile.use((req, _res, next) => {
    const allowed = req.method === 'GET' ? /^\/(workspace(\/activity)?|company\/(control|usage|digest)|board|departments(\/usage)?|projects(\/[\w-]+(\/(usage|history|meetings\/\d+))?)?|runners|employees(\/[\w-]+\/(history|impact))?)$/ :
      /^\/(company\/control|employees(\/[\w-]+\/manage)?|projects(\/[\w-]+\/(approve|answer|revise|retry|budget|cancel|town-hall|meetings|threads\/[\w-]+\/recover))?)$/;
    requireCondition(['GET', 'POST'].includes(req.method) && allowed.test(req.path), 'Use your signed-in browser to manage devices.', 403);
    next();
  }, owner);
}

export function managePhones(owner: Router, pool: Pool) {
  owner.post('/phones/code', async (_req, res) => {
    const code = randomBytes(10).toString('hex').toUpperCase();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    await pool.query(`INSERT INTO phone_codes(code_hash,issuer,expires_at) VALUES($1,$2,$3)
      ON CONFLICT (issuer) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at`,
    [hash(code), res.locals.session, expiresAt]);
    res.status(201).json({ code, expiresAt });
  });
  owner.get('/phones', async (_req, res) => {
    const { rows } = await pool.query('SELECT id,name,expires_at AS "expiresAt" FROM phones WHERE expires_at>now() ORDER BY expires_at DESC');
    res.json(rows);
  });
  owner.post('/phones/:id/revoke', async (req, res) => {
    const result = await pool.query('DELETE FROM phones WHERE id=$1', [id.parse(req.params.id)]);
    requireCondition(result.rowCount, 'Phone session already ended', 404);
    res.json({ ok: true });
  });
}
