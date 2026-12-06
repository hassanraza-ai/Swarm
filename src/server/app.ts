import express, { type ErrorRequestHandler, type Request } from 'express';
import { createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { id, message, projectSetup, runnerRegistration } from '../shared/protocol.js';
import { HttpError, requireCondition } from './errors.js';
import { transaction } from './db.js';
import * as workflow from './workflow.js';

const secret = z.string().regex(/^[\w-]{43}$/);
const leaseBody = z.object({ lease: secret });
const completionBody = z.discriminatedUnion('ok', [
  leaseBody.extend({ ok: z.literal(true), result: z.json() }),
  leaseBody.extend({ ok: z.literal(false), error: message }),
]);

interface Options {
  ownerPassword: string;
  origin: string;
}
export function createApp(db: Pool, options: Options) {
  const app = express();
  const api = express.Router();
  const owner = express.Router();
  const runner = express.Router();
  app.disable('x-powered-by');
  const secure = new URL(options.origin).protocol === 'https:';
  const cookieName = secure ? '__Host-swarm' : 'swarm-session';
  const cookie = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };
  const cookieSecret = (req: Request) => {
    const pair = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='));
    return secret.safeParse(pair?.slice(cookieName.length + 1));
  };
  const ownerPassword = createHash('sha256').update(options.ownerPassword).digest();
  let failures = 0, failureReset = 0;
  const act = <T>(fn: (client: PoolClient) => Promise<T>) => transaction(db, fn);
  const runnerSecret = (req: Request) => {
    const result = secret.safeParse(req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]);
    requireCondition(result.success, 'Runner authentication required', 401);
    return result.data;
  };
  const asRunner = <T>(req: Request, fn: (client: PoolClient, enrolled: Awaited<ReturnType<typeof workflow.identifyRunner>>) => Promise<T>) => {
    const credential = runnerSecret(req);
    return act(async client => fn(client, await workflow.identifyRunner(client, credential)));
  };

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    next();
  });
  api.use(express.json({ limit: '2mb' }), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });
  api.use('/runner', runner);
  runner.post('/enroll', async (req, res) => {
    const { code, registration } = z.object({ code: secret, registration: runnerRegistration }).parse(req.body);
    res.status(201).json(await act(client => workflow.enroll(client, registration, code)));
  });
  runner.post('/claim', async (req, res) => {
    res.json(await asRunner(req, workflow.claim));
  });
  runner.post('/jobs/:id/heartbeat', async (req, res) => {
    const jobId = id.parse(req.params.id), { lease } = leaseBody.parse(req.body);
    await asRunner(req, (db, runner) => workflow.heartbeat(db, runner, jobId, lease));
    res.json({ ok: true });
  });
  runner.post('/jobs/:id/event', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const { lease, text } = leaseBody.extend({ text: z.string().trim().min(1).max(220) }).parse(req.body);
    await asRunner(req, async (db, runner) => {
      const { j, p } = await workflow.leasedJob(db, runner, jobId, lease);
      await workflow.activity(db, p, j.label + ' · ' + text);
    });
    res.json({ ok: true });
  });
  runner.post('/jobs/:id/complete', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const body = completionBody.parse(req.body);
    await asRunner(req, (db, runner) => workflow.complete(db, runner, jobId, body.lease, body));
    res.json({ ok: true });
  });
  runner.use((_req, _res) => { throw new HttpError(404, 'Runner endpoint not found'); });

  api.use((req, _res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      requireCondition(req.headers.origin === options.origin, 'Request origin is invalid', 403);
    }
    next();
  });
  api.post('/login', async (req, res) => {
    const password = z.object({ password: z.string().max(1024) }).parse(req.body).password;
    if (failureReset < Date.now()) {
      failures = 0;
      failureReset = Date.now() + 60_000;
    }
    requireCondition(failures < 12, 'Too many sign-in attempts. Try again in a minute.', 429);
    const match = timingSafeEqual(ownerPassword, createHash('sha256').update(password).digest());
    if (!match) {
      failures++;
      throw new HttpError(401, 'Owner password is incorrect');
    }
    const existing = cookieSecret(req);
    const value = workflow.token();
    await act(async db => {
      if (existing.success) await db.query('DELETE FROM sessions WHERE token_hash=$1', [workflow.hash(existing.data)]);
      await db.query('DELETE FROM sessions WHERE expires_at<=now()');
      await db.query("INSERT INTO sessions VALUES($1,now()+interval '12 hours')", [workflow.hash(value)]);
    });
    res.cookie(cookieName, value, { ...cookie, maxAge: 12 * 60 * 60 * 1000 }).json({ ok: true });
  });
  api.use(owner);
  owner.use(async (req, _res, next) => {
    const credential = cookieSecret(req);
    requireCondition(credential.success, 'Sign in to Swarm', 401);
    const valid = await db.query('SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at>now()', [workflow.hash(credential.data)]);
    requireCondition(valid.rowCount, 'Session expired. Sign in to Swarm.', 401);
    next();
  });
  owner.post('/logout', async (req, res) => {
    const credential = cookieSecret(req);
    if (credential.success) await db.query('DELETE FROM sessions WHERE token_hash=$1', [workflow.hash(credential.data)]);
    res.clearCookie(cookieName, cookie).json({ ok: true });
  });
  owner.get('/projects', async (_req, res) => res.json(await workflow.projects(db)));
  owner.get('/runners', async (_req, res) => res.json(await workflow.runners(db)));
  owner.post('/enrollment-codes', async (_req, res) => {
    const code = workflow.token();
    await act(async db => {
      await db.query('DELETE FROM enrollment_codes WHERE expires_at<=now()');
      await db.query("INSERT INTO enrollment_codes VALUES($1,now()+interval '15 minutes')", [workflow.hash(code)]);
    });
    res.status(201).json({ code });
  });
  owner.post('/runners/:id/revoke', async (req, res) => {
    const runnerId = id.parse(req.params.id);
    await act(async db => {
      const updated = await db.query('UPDATE runners SET revoked=true WHERE id=$1', [runnerId]);
      requireCondition(updated.rowCount, 'Runner not found', 404);
      await workflow.reap(db);
    });
    res.json({ ok: true });
  });
  owner.post('/projects', async (req, res) => {
    const setup = projectSetup.parse(req.body);
    const id = await act(db => workflow.createProject(db, setup));
    res.status(201).json({ id });
  });
  owner.get('/projects/:id', async (req, res) => {
    const projectId = id.parse(req.params.id);
    res.json(await act(db => workflow.details(db, projectId)));
  });
  owner.post('/projects/:id/approve', async (req, res) => {
    const projectId = id.parse(req.params.id), { revisionId } = z.object({ revisionId: id }).parse(req.body);
    await act(db => workflow.approve(db, projectId, revisionId));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/answer', async (req, res) => {
    const projectId = id.parse(req.params.id), body = z.object({ questionJob: id, answer: message }).parse(req.body);
    await act(db => workflow.answer(db, projectId, body.questionJob, body.answer));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/revise', async (req, res) => {
    const projectId = id.parse(req.params.id);
    const { feedback, setup } = z.object({ feedback: message, setup: projectSetup.optional() }).parse(req.body);
    await act(db => workflow.requestRevision(db, projectId, feedback, setup));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/retry', async (req, res) => {
    const projectId = id.parse(req.params.id), { jobId } = z.object({ jobId: id }).parse(req.body);
    await act(db => workflow.retry(db, projectId, jobId));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/cancel', async (req, res) => {
    const projectId = id.parse(req.params.id);
    await act(db => workflow.cancel(db, projectId));
    res.json({ ok: true });
  });
  owner.use((_req, _res) => { throw new HttpError(404, 'Endpoint not found'); });
  app.use('/api/v1', api);
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      res.status(422).json({ error: issue ? [issue.path.join('.'), issue.message].filter(Boolean).join(' · ') : 'Invalid input' });
    } else if (error?.type === 'entity.too.large' || error?.type === 'entity.parse.failed') {
      res.status(error.status).json({ error: 'Invalid request body' });
    } else {
      console.error(error);
      res.status(500).json({ error: 'Swarm could not complete the request' });
    }
  };
  app.use(errorHandler);
  return app;
}
