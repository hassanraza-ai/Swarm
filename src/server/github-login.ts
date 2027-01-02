import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { Database } from './db.js';
import { requireCondition } from './errors.js';

export interface GitHubLogin {
  clientId: string;
  clientSecret: string;
  ownerId: string;
  reportViewerIds?: readonly string[];
  request?: typeof fetch;
}

export function githubSettings(env: NodeJS.ProcessEnv): GitHubLogin | undefined {
  const { SWARM_GITHUB_CLIENT_ID: clientId, SWARM_GITHUB_CLIENT_SECRET: clientSecret, SWARM_GITHUB_OWNER_ID: ownerId } = env;
  const viewers = env.SWARM_GITHUB_REPORT_VIEWER_IDS?.trim();
  if (!clientId && !clientSecret && !ownerId && !viewers) return;
  if (!clientId?.trim() || !clientSecret?.trim() || !ownerId || !/^[1-9]\d*$/.test(ownerId)) {
    throw new Error('GitHub sign-in needs SWARM_GITHUB_CLIENT_ID, SWARM_GITHUB_CLIENT_SECRET and a numeric SWARM_GITHUB_OWNER_ID.');
  }
  if (!viewers) return { clientId, clientSecret, ownerId };
  const reportViewerIds = viewers.split(',').map(value => value.trim());
  if (!reportViewerIds.every(value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) ||
      new Set(reportViewerIds).size !== reportViewerIds.length || reportViewerIds.includes(ownerId)) {
    throw new Error('SWARM_GITHUB_REPORT_VIEWER_IDS must list distinct numeric GitHub IDs other than the owner.');
  }
  return { clientId, clientSecret, ownerId, reportViewerIds };
}

// Store viewer sessions outside the owner session table. Reconfiguring an
// owner, enabling password login or rolling back cannot promote a viewer.
export const loginSchema = `
  CREATE TABLE IF NOT EXISTS report_sessions (
    token_hash text PRIMARY KEY, user_id text NOT NULL, login text NOT NULL, expires_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS github_challenges (
    state_hash text PRIMARY KEY, verifier_hash text NOT NULL, expires_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS github_sessions (
    token_hash text PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
    user_id text NOT NULL, login text NOT NULL
  );
`;

// Run before listening so removing and later restoring a viewer cannot
// reactivate the previous session. Keep authorized viewers across restarts.
export async function pruneReportSessions(db: Database, config?: GitHubLogin) {
  const ids = config?.reportViewerIds ?? [];
  if (!ids.length) {
    await db.query('DELETE FROM report_sessions');
    return;
  }
  const slots = ids.map((_, i) => '$' + (i + 1)).join(',');
  await db.query(`DELETE FROM report_sessions WHERE expires_at<=now() OR user_id NOT IN (${slots})`, [...ids]);
}

type Transaction = <T>(work: (db: Database) => Promise<T>) => Promise<T>;
export type Identity = { userId: string; login: string };
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const nonce = () => randomBytes(32).toString('base64url');
const challenge = z.string().regex(/^[\w-]{43}$/);
const lifetime = 10 * 60 * 1000;

async function identify(config: GitHubLogin, callback: string, code: string, verifier: string): Promise<Identity> {
  const request = config.request ?? fetch;
  const token = await request('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { Accept: 'application/json' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret,
      redirect_uri: callback, code, code_verifier: verifier }),
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!token.ok) throw new Error('Authorization failed');
  const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await token.json());
  const response = await request('https://api.github.com/user', {
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + access_token },
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Identity unavailable');
  const user = z.object({ id: z.number().int().positive(), login: z.string().min(1).max(100) }).parse(await response.json());
  return { userId: String(user.id), login: user.login };
}

export function mountGitHubLogin(router: Router, origin: string, config: GitHubLogin, act: Transaction,
  startSession: (req: Request, res: Response, identity: Identity) => Promise<void>) {
  const secure = new URL(origin).protocol === 'https:';
  const cookie = { secure, path: '/', httpOnly: true, sameSite: 'lax' as const };
  const key = secure ? '__Host-swarm-verifier' : 'swarm-verifier';
  const callback = origin + '/api/v1/auth/github/callback';
  router.get('/auth/github', async (_req, res) => {
    const verifier = nonce(), state = nonce();
    await act(async db => {
      await db.query('DELETE FROM github_challenges WHERE expires_at<=now()');
      const result = await db.query<{ total: number | string }>('SELECT count(*) AS total FROM github_challenges');
      requireCondition(Number(result.rows[0].total) < 256, 'Too many sign-in requests. Try again later.', 429);
      await db.query('INSERT INTO github_challenges(state_hash,verifier_hash,expires_at) VALUES($1,$2,$3)',
        [digest(state), digest(verifier), new Date(Date.now() + lifetime).toISOString()]);
    });
    const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: callback,
      state, code_challenge: digest(verifier), code_challenge_method: 'S256' });
    res.cookie(key, verifier, { ...cookie, maxAge: lifetime });
    res.redirect(303, 'https://github.com/login/oauth/authorize?' + params);
  });
  router.get('/auth/github/callback', async (req, res) => {
    const raw = req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(key + '='));
    const verifier = challenge.safeParse(raw?.slice(key.length + 1));
    const state = challenge.safeParse(req.query.state);
    const fail = () => res.redirect(303, '/?signin=failed');
    if (!state.success || !verifier.success) return fail();
    const used = await act(db => db.query(
      'DELETE FROM github_challenges WHERE state_hash=$1 AND verifier_hash=$2 AND expires_at>now()',
      [digest(state.data), digest(verifier.data)]));
    if (!used.rowCount) return fail();
    res.clearCookie(key, cookie);
    const code = z.string().min(1).max(512).safeParse(req.query.code);
    if (!code.success) return fail();
    // Never log the provider response, verifier or access token.
    const identity = await identify(config, callback, code.data, verifier.data).catch(() => null);
    if (!identity || (identity.userId !== config.ownerId && !config.reportViewerIds?.includes(identity.userId))) return fail();
    await startSession(req, res, identity);
    res.redirect(303, '/');
  });
}
