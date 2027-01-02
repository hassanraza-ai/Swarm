import { retirement } from './retirement.js';
import { retirementChange } from '../shared/retirement.js';
import { discussionPage } from './town-hall.js';
import { Digest } from './digest.js';
import { readSharing, changeSharing, sharingChange } from './wiki-grants.js';
import { changeRoutine, readRoutine, routineChange } from './routines.js';
import { changeDeliverable, deliverableChange, deliverableQuery, readDeliverables } from './deliverables.js';
import { changeRunner, previewRunner, revokeRunner } from './runner-control.js';
import { history, historyQuery } from './history.js';
import { sharedActivity } from './activity.js';
import { measurement } from '../shared/metering.js';
import { staffUsage } from '../shared/staff-usage.js';
import { recordUsage, runUsage, allocations, UsageReport } from './usage.js';
import { accessHold, restoreAccess } from './github-access.js';
import { departments, changeDepartment, departmentChange, departmentApproval } from './departments.js';
import { meetingChange } from '../shared/meeting-change.js';
import { bookKey, runbooks, changeBook, searchBook } from './runbooks.js';
import { wikiChange, wikiSearch, changePage, searchPages } from './knowledge.js';
import { control, previewControl } from './control.js';
import { companyBoard } from './board.js';
import { managePhones, mountPhones } from './phones.js';
import { mountReplies, type Webhook } from './github-replies.js';
import { handoffStatus, recoverThread } from './mailbox.js';
import type { Destination } from './github-issues.js';
import { requestPairing, previewPairing, decidePairing, confirmPairing } from './pairing.js';
import { mountGitHubLogin, type GitHubLogin, type Identity } from './github-login.js';
import { employeePolicy } from '../shared/employee-policy.js';
import { readPolicy, savePolicy } from './employee-access.js';
import { createStarterTeam, starterRequest } from './starter-team.js';
import { teams, saveTeam, removeTeam } from './teams.js';
import { teamDraft, teamMapping } from '../shared/teams.js';
import { directory, hire, manageEmployee, previewEmployee } from './employees.js';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import { createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transferRequest, transferSource } from '../shared/protocol.js';
import { budgetIncrease, hireProfile, staffAction, staffing, reviewer, id, message, projectSetup, runnerRegistration, ownerMessage, townHallCursor, townHallMessage } from '../shared/protocol.js';
import { HttpError, requireCondition } from './errors.js';
import { transaction, type Database } from './db.js';
import { archivesSource, LocalStore, localRunnerId } from './local-store.js';
import * as workflow from './workflow.js';

const secret = z.string().regex(/^[\w-]{43}$/);
const leaseBody = z.object({ lease: secret });
const completedLease = leaseBody.extend({ usage: measurement.optional() });
const completionBody = z.discriminatedUnion('ok', [
  completedLease.extend({ ok: z.literal(true), result: z.json() }),
  completedLease.extend({ ok: z.literal(false), error: message }),
]);

interface Options {
  ownerPassword?: string;
  github?: GitHubLogin;
  mailbox?: Destination & { verifyAccess?: () => Promise<void> };
  webhook?: Webhook;
  origin: string;
}
export function createApp(db: Pool | LocalStore, options: Options) {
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
  const local = db instanceof LocalStore ? db : undefined;
  const ownerPassword = options.ownerPassword ? createHash('sha256').update(options.ownerPassword).digest() : undefined;
  const signIn = Boolean(ownerPassword || options.github);
  const ownerHost = new URL(options.origin).host;
  let failures = 0, failureReset = 0;
  const act = <T>(fn: (client: Database) => Promise<T>, scope: Parameters<LocalStore['transaction']>[0] = 'catalog') =>
    db instanceof LocalStore ? db.transaction(scope, fn) : transaction(db, fn);
  const runnerSecret = (req: Request) => {
    const result = secret.safeParse(req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]);
    requireCondition(result.success, 'Runner authentication required', 401);
    return result.data;
  };
  const asRunner = <T>(req: Request, job: string, fn: (client: Database, enrolled: Awaited<ReturnType<typeof workflow.identifyRunner>>) => Promise<T>,
    readOnly = false) => {
    const credential = runnerSecret(req);
    return act(async client => fn(client, await workflow.identifyRunner(client, credential)), { job, readOnly });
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
  if (options.webhook && !(db instanceof LocalStore)) mountReplies(api, db, options.webhook);
  api.use(express.json({ limit: '2mb' }), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.get('/health', async (_req, res) => {
    await act(db => db.query('SELECT 1'));
    res.json({ ok: true });
  });
  api.use('/runner', runner);
  runner.post('/pair', async (req, res) => {
    const registration = runnerRegistration.parse(req.body);
    requireCondition(JSON.stringify(registration).length <= 16384, 'Pairing description is too large', 422);
    res.status(201).json(await act(client => requestPairing(client, registration)));
  });
  runner.post('/pair/confirm', async (req, res) => {
    const proof = runnerSecret(req);
    res.json(await act(client => confirmPairing(client, proof)));
  });
  runner.post('/enroll', async (req, res) => {
    const { code, registration } = z.object({ code: secret, registration: runnerRegistration }).parse(req.body);
    res.status(201).json(await act(client => workflow.enroll(client, registration, code)));
  });
  runner.post('/claim', async (req, res) => {
    const credential = runnerSecret(req);
    res.json(local ? await local.claim(credential) :
      await act(async client => workflow.claim(client, await workflow.identifyRunner(client, credential))));
  });
  runner.post('/jobs/:id/heartbeat', async (req, res) => {
    const jobId = id.parse(req.params.id), { lease } = leaseBody.parse(req.body);
    const leaseSeconds = await asRunner(req, jobId, (db, runner) => workflow.heartbeat(db, runner, jobId, lease));
    res.json({ ok: true, leaseSeconds });
  });
  runner.post('/jobs/:id/event', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const { lease, text } = leaseBody.extend({ text: z.string().trim().min(1).max(220) }).parse(req.body);
    await asRunner(req, jobId, async (db, runner) => {
      const { j, p } = await workflow.leasedJob(db, runner, jobId, lease);
      await workflow.activity(db, p, j.label + ' · ' + text);
    });
    res.json({ ok: true });
  });
  runner.post('/jobs/:id/discussion', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const { lease, after } = leaseBody.extend(townHallCursor.shape).parse(req.body);
    const posts = await asRunner(req, jobId, (db, runner) => workflow.readAgentDiscussion(db, runner, jobId, lease, after), true);
    res.json({ posts });
  });
  runner.post('/jobs/:id/message', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const { lease, ...message } = leaseBody.extend(townHallMessage.shape).parse(req.body);
    const postId = await asRunner(req, jobId, (db, runner) => workflow.postAgentMessage(db, runner, jobId, lease, message));
    res.status(201).json({ id: postId });
  });
  runner.post('/jobs/:id/complete', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const body = completionBody.parse(req.body);
    const archive = await asRunner(req, jobId, async (db, runner) => {
      const { j, p } = await workflow.leasedJob(db, runner, jobId, body.lease);
      if (body.usage && p.setup.limits) {
        const approved = p.setup.providers?.find(item => item.id === runner.id)
          ?.adapters.find(item => item.name === j.adapter)?.manifest;
        await recordUsage(db, j.id, j.attempt, approved, body.usage);
      }
      await workflow.complete(db, runner, jobId, body.lease, body);
      return body.ok && p.setup.repository !== 'local' && archivesSource(j.mode) ? p.id : null;
    });
    if (archive) local?.archiveSource(archive, jobId);
    res.json({ ok: true });
  });
  runner.use((_req, _res) => { throw new HttpError(404, 'Runner endpoint not found'); });

  const phonePool = secure && signIn && !(db instanceof LocalStore) ? db : undefined;
  if (phonePool) mountPhones(api, owner, phonePool, Boolean(ownerPassword), options.github?.ownerId);

  api.use((req, _res, next) => {
    if (!signIn) requireCondition(local && req.headers.host === ownerHost, 'Invalid local app host', 403);
    if (!['GET', 'HEAD'].includes(req.method)) {
      requireCondition(req.headers.origin === options.origin, 'Request origin is invalid', 403);
    }
    next();
  });
  async function endSession(db: Database, secret: string) {
    const hash = workflow.hash(secret);
    await db.query('DELETE FROM sessions WHERE token_hash=$1', [hash]);
    await db.query('DELETE FROM report_sessions WHERE token_hash=$1', [hash]);
  }
  async function startSession(req: Request, res: Response, identity?: Identity) {
    const existing = cookieSecret(req);
    const value = workflow.token();
    await act(async db => {
      if (existing.success) await endSession(db, existing.data);
      const expires = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
      await db.query('DELETE FROM report_sessions WHERE expires_at<=now()');
      if (identity && identity.userId !== options.github?.ownerId) {
        requireCondition(options.github?.reportViewerIds?.includes(identity.userId), 'Sign-in is no longer available.', 403);
        await db.query('INSERT INTO report_sessions(token_hash,user_id,login,expires_at) VALUES($1,$2,$3,$4)',
          [workflow.hash(value), identity.userId, identity.login, expires]);
        return;
      }
      await db.query('DELETE FROM sessions WHERE expires_at<=now()');
      await db.query('INSERT INTO sessions VALUES($1,$2)', [workflow.hash(value), expires]);
      if (identity) await db.query('INSERT INTO github_sessions(token_hash,user_id,login) VALUES($1,$2,$3)',
        [workflow.hash(value), identity.userId, identity.login]);
    });
    res.cookie(cookieName, value, { ...cookie, maxAge: 12 * 60 * 60 * 1000 });
  }
  api.get('/auth/methods', (_req, res) => res.json({ password: Boolean(ownerPassword), github: Boolean(options.github) }));
  if (options.github) mountGitHubLogin(api, options.origin, options.github, act, startSession);
  api.post('/login', async (req, res) => {
    requireCondition(ownerPassword, 'Password sign-in is disabled', 404);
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
    await startSession(req, res);
    res.json({ ok: true });
  });
  api.use(owner);
  owner.use(async (req, _res, next) => {
    if (!signIn || _res.locals.phone) return next();
    const credential = cookieSecret(req);
    requireCondition(credential.success, 'Sign in to Swarm', 401);
    const hash = workflow.hash(credential.data);
    const { rows: [session] } = await act(db => db.query<{
      user_id: string | null; login: string | null; kind: string;
    }>(`SELECT g.user_id,g.login,'owner' AS kind FROM sessions s
        LEFT JOIN github_sessions g ON g.token_hash=s.token_hash WHERE s.token_hash=$1 AND s.expires_at>now()
        UNION ALL SELECT user_id,login,'viewer' AS kind FROM report_sessions WHERE token_hash=$1 AND expires_at>now()`,
    [hash]));
    if (session?.kind === 'viewer') {
      requireCondition(session.user_id && session.user_id !== options.github?.ownerId &&
        options.github?.reportViewerIds?.includes(session.user_id), 'Report access ended. Sign in again.', 401);
      if (req.method === 'GET' && req.path === '/workspace') {
        _res.json({ role: 'report-viewer', signIn: true, local: false, githubLogin: session.login });
        return;
      }
      requireCondition((req.method === 'GET' && req.path === '/company/digest') ||
        (req.method === 'POST' && req.path === '/logout'), 'This account can only read the daily digest.', 403);
      return next();
    }
    requireCondition(session && (session.user_id ? session.user_id === options.github?.ownerId : ownerPassword),
      'Session expired. Sign in to Swarm.', 401);
    _res.locals.session = hash;
    _res.locals.githubLogin = session.login;
    next();
  });
  if (phonePool) managePhones(owner, phonePool);
  owner.post('/logout', async (req, res) => {
    const credential = cookieSecret(req);
    if (credential.success) await act(db => endSession(db, credential.data));
    res.clearCookie(cookieName, cookie).json({ ok: true });
  });
  owner.get('/company/digest', async (_req, res) => {
    res.json(local ? await local.dailyDigest() : await act(async db => {
      const report = new Digest();
      await report.include(db, false);
      return report.result();
    }));
  });
  owner.get('/company/usage', async (_req, res) => {
    res.json(local ? await local.companyUsage() : await act(async db => {
      const report = new UsageReport();
      await report.include(db);
      return report.result();
    }));
  });
  owner.get('/company/control', async (_req, res) => {
    res.json(local ? await local.previewCompany() : await act(db => previewControl(db)));
  });
  owner.post('/company/control', async (req, res) => {
    const change = z.object({ paused: z.boolean(), version: z.number().int().nonnegative(),
      keep: z.object({ id, generation: z.number().int().positive() }).strict().optional(),
      preview: z.string().regex(/^[a-f0-9]{64}$/).optional() }).parse(req.body);
    res.json(local ? await local.company(change) : await act(db => control(db, change)));
  });
  owner.post('/github/restore', async (req, res) => {
    const { version, repositoryId } = z.object({ version: z.string().regex(/^[1-9]\d{0,18}$/),
      repositoryId: z.number().int().positive() }).parse(req.body);
    const dest = options.mailbox;
    requireCondition(!(db instanceof LocalStore) && dest?.verifyAccess && dest.repositoryId === repositoryId &&
      options.webhook && !res.locals.phone, 'Use a signed-in browser with the configured GitHub App.', 403);
    await restoreAccess(db, dest, version, dest.verifyAccess);
    res.json({ ok: true });
  });
  const activity = () => db instanceof LocalStore ? db.activity.current : sharedActivity(db);
  owner.get('/workspace/activity', async (_req, res) => res.json({ marker: await activity() }));
  owner.get('/workspace', async (_req, res) => res.json({ local: Boolean(local), activity: await activity(),
    control: local ? await local.company() : await act(db => control(db)),
    githubHold: options.mailbox && !local ? await act(db => accessHold(db, options.mailbox!)) : undefined,
    mailbox: options.mailbox && { repository: options.mailbox.repository, repositoryId: options.mailbox.repositoryId },
    departmentApprovals: true, managePhones: Boolean(phonePool && !res.locals.phone), signIn, githubLogin: res.locals.githubLogin, projectsRoot: local?.projectsRoot, localRunnerId: local ? localRunnerId : undefined }));
  owner.get('/projects', async (_req, res) => res.json(local ? await local.summaries() : await act(workflow.projects)));
  owner.get('/departments/usage', async (_req, res) =>
    res.json(staffUsage(local ? await local.allocations() : await act(allocations))));
  owner.get('/board', async (_req, res) => res.json(local ? await local.board() :
    await act(async db => companyBoard(db, await directory(db)))));
  owner.get('/departments', async (_req, res) => res.json(await act(departments)));
  owner.post('/departments', async (req, res) => {
    const change = departmentChange.parse(req.body);
    res.json(await act(db => changeDepartment(db, change)));
  });
  owner.get('/team-templates', async (_req, res) => res.json(await act(teams)));
  owner.post('/team-templates', async (req, res) => {
    const draft = teamDraft.parse(req.body);
    res.status(201).json(await act(db => saveTeam(db, draft)));
  });
  owner.post('/team-templates/start', async (req, res) => {
    const draft = starterRequest.parse(req.body);
    res.status(201).json(await act(db => createStarterTeam(db, draft)));
  });
  owner.post('/team-templates/:id/remove', async (req, res) => {
    const templateId = id.parse(req.params.id);
    await act(db => removeTeam(db, templateId));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/team-preview', async (req, res) => {
    const project = id.parse(req.params.id), input = teamMapping.parse(req.body);
    res.json(await act(db => workflow.previewTeam(db, project, input), { project, readOnly: 'with-catalog' }));
  });
  owner.get('/employees', async (_req, res) => res.json(await act(directory)));
  owner.post('/employees', async (req, res) => {
    const profile = hireProfile.parse(req.body);
    res.status(201).json(await act(db => hire(db, profile)));
  });
  owner.get('/employees/:id/permissions', async (req, res) => {
    const policy = await act(db => readPolicy(db, id.parse(req.params.id)));
    requireCondition(policy, 'Employee not found', 404);
    res.json(policy);
  });
  owner.post('/employees/:id/permissions', async (req, res) => {
    const person = id.parse(req.params.id), change = employeePolicy.parse(req.body);
    res.json(await act(db => savePolicy(db, person, change)));
  });
  owner.get('/employees/:id/retirement', async (req, res) => {
    const person = id.parse(req.params.id);
    res.json(local ? await local.retirement(person) : await act(db => retirement(db, person)));
  });
  owner.post('/employees/:id/retirement', async (req, res) => {
    const person = id.parse(req.params.id), change = retirementChange.parse(req.body);
    const result = local ? await local.retirement(person, change) : await act(db => retirement(db, person, change));
    res.json({ retired: result.retired });
  });
  owner.get('/employees/:id/impact', async (req, res) => {
    const person = id.parse(req.params.id);
    res.json(local ? await local.previewEmployee(person) : await act(db => previewEmployee(db, person)));
  });
  owner.post('/employees/:id/manage', async (req, res) => {
    const person = id.parse(req.params.id), change = staffAction.parse(req.body);
    res.json(local ? await local.manageEmployee(person, change) : await act(db => manageEmployee(db, person, change)));
  });
  owner.get('/employees/:id/history', async (req, res) => {
    const person = id.parse(req.params.id);
    const events = await act(db => db.query(
      'SELECT id,action,recorded_at AS "recordedAt" FROM employee_history WHERE employee_id=$1 ORDER BY recorded_at DESC LIMIT 30',
      [person]));
    res.json(events.rows);
  });
  owner.get('/runners', async (_req, res) => res.json(await act(workflow.runners)));
  owner.post('/pairings/preview', async (req, res) => {
    const { code } = z.object({ code: z.string().max(24).transform(value =>
      value.replace(/[ -]/g, '').toUpperCase()).pipe(z.string().regex(/^[A-F0-9]{12}$/)) }).parse(req.body);
    res.json(await act(client => previewPairing(client, code)));
  });
  owner.post('/pairings/:id/decision', async (req, res) => {
    const requestId = id.parse(req.params.id);
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    await act(client => decidePairing(client, requestId, approve));
    res.json({ ok: true });
  });
  owner.post('/enrollment-codes', async (_req, res) => {
    const code = workflow.token();
    await act(async db => {
      await db.query('DELETE FROM enrollment_codes WHERE expires_at<=now()');
      await db.query('INSERT INTO enrollment_codes VALUES($1,$2)', [workflow.hash(code), new Date(Date.now() + 15 * 60 * 1000).toISOString()]);
    });
    res.status(201).json({ code });
  });
  owner.get('/runners/:id/control', async (req, res) => {
    const runnerId = id.parse(req.params.id);
    res.json(local ? await local.previewRunner(runnerId) : await act(db => previewRunner(db, runnerId)));
  });
  owner.post('/runners/:id/control', async (req, res) => {
    const runnerId = id.parse(req.params.id);
    const change = z.strictObject({ paused: z.boolean(), version: z.number().int().nonnegative(),
      preview: z.string().regex(/^[a-f0-9]{64}$/).optional() }).parse(req.body);
    res.json(local ? await local.changeRunner(runnerId, change) : await act(db => changeRunner(db, runnerId, change)));
  });
  owner.post('/runners/:id/revoke', async (req, res) => {
    const runnerId = id.parse(req.params.id);
    const { preview } = z.strictObject({ preview: z.string().regex(/^[a-f0-9]{64}$/).optional() }).parse(req.body ?? {});
    if (local) {
      await local.revokeRunner(runnerId, preview);
      await local.sweep();
    } else await act(async db => {
      await revokeRunner(db, runnerId, preview);
      await workflow.reap(db);
    });
    res.json({ ok: true });
  });
  owner.post('/projects/open', async (req, res) => {
    requireCondition(local, 'Opening a package requires the local app', 404);
    const { path } = z.object({ path: z.string().trim().min(1).max(4096) }).parse(req.body);
    res.json({ id: await local.openProject(path) });
  });
  owner.post('/projects', async (req, res) => {
    const { sourcePath, ...setup } = projectSetup.extend({ sourcePath: z.string().trim().min(1).max(4096).optional() }).parse(req.body);
    requireCondition(!res.locals.phone || !setup?.direct, 'Use a signed-in browser to set a verification command.', 403);
    requireCondition(local || (setup.repository !== 'local' && !sourcePath), 'A local source requires the local app', 422);
    const projectId = local ? await local.createProject(setup, sourcePath) : await act(db => workflow.createProject(db, setup));
    res.status(201).json({ id: projectId });
  });
  owner.get('/projects/:id', async (req, res) => {
    const projectId = id.parse(req.params.id);
    res.json(local ? await local.detail(projectId) : await act(async db => {
      const view = await workflow.details(db, projectId);
      if (view.threads?.length) view.threads = await handoffStatus(db, view.project);
      return view;
    }));
  });
  owner.get('/projects/:id/history', async (req, res) => {
    const project = id.parse(req.params.id);
    const { before } = historyQuery.parse(req.query);
    res.json(await act(db => history(db, project, before), { project, readOnly: true }));
  });
  owner.get('/projects/:id/usage', async (req, res) => {
    const project = id.parse(req.params.id);
    const { generation, page } = z.object({
      generation: z.coerce.number().int().positive(), page: z.coerce.number().int().min(0).default(0),
    }).strict().parse(req.query);
    res.json(await act(db => runUsage(db, project, generation, page), { project, readOnly: true }));
  });
  owner.get('/projects/:id/routine', async (req, res) => {
    const project = id.parse(req.params.id);
    res.json(await act(db => readRoutine(db, project, !!local), { project, readOnly: 'with-catalog' }));
  });
  owner.post('/projects/:id/routine', async (req, res) => {
    const project = id.parse(req.params.id), change = routineChange.parse(req.body);
    res.json(await act(db => changeRoutine(db, project, !!local, change), { project }));
  });
  owner.get('/projects/:id/deliverables', async (req, res) => {
    const project = id.parse(req.params.id), { offset } = deliverableQuery.parse(req.query);
    res.json(await act(db => readDeliverables(db, project, offset), { project, readOnly: true }));
  });
  owner.post('/projects/:id/deliverables', async (req, res) => {
    const project = id.parse(req.params.id), change = deliverableChange.parse(req.body);
    const actor = res.locals.githubLogin ? '@' + res.locals.githubLogin : 'Workspace owner';
    res.json(await act(db => changeDeliverable(db, project, actor, change), { project }));
  });
  owner.get('/runbooks', async (_req, res) => res.json(await act(runbooks)));
  owner.post('/runbooks/:key/search', async (req, res) => {
    const key = bookKey.parse(req.params.key), search = wikiSearch.parse(req.body);
    res.json(await act(db => searchBook(db, key, search)));
  });
  owner.post('/runbooks/:key', async (req, res) => {
    const key = bookKey.parse(req.params.key), change = wikiChange.parse(req.body);
    const actor = res.locals.githubLogin ? '@' + res.locals.githubLogin : 'Workspace owner';
    res.json(await act(db => changeBook(db, key, actor, change)));
  });
  owner.get('/projects/:id/wiki/sharing', async (req, res) => {
    const project = id.parse(req.params.id);
    res.json(await act(db => readSharing(db, project, !!local), { project, readOnly: 'with-catalog' }));
  });
  owner.post('/projects/:id/wiki/sharing', async (req, res) => {
    const project = id.parse(req.params.id), change = sharingChange.parse(req.body);
    res.json(await act(db => changeSharing(db, project, !!local, change), { project }));
  });
  owner.post('/projects/:id/wiki/search', async (req, res) => {
    const project = id.parse(req.params.id), search = wikiSearch.parse(req.body);
    res.json(await act(db => searchPages(db, project, search), { project }));
  });
  owner.post('/projects/:id/wiki', async (req, res) => {
    const project = id.parse(req.params.id), change = wikiChange.parse(req.body);
    const actor = res.locals.githubLogin ? '@' + res.locals.githubLogin : 'Workspace owner';
    res.json(await act(db => changePage(db, project, actor, change), { project }));
  });
  owner.get('/projects/:id/meetings/:number', async (req, res) => {
    const project = id.parse(req.params.id), number = z.coerce.number().int().positive().max(2147483647).parse(req.params.number);
    res.json(await act(db => workflow.pastMeeting(db, project, number), { project, readOnly: true }));
  });
  owner.post('/projects/:id/meetings', async (req, res) => {
    const project = id.parse(req.params.id), change = meetingChange.parse(req.body);
    await act(db => workflow.meeting(db, project, change), { project });
    res.json({ ok: true });
  });
  owner.get('/projects/:id/town-hall/history', async (req, res) => {
    const project = id.parse(req.params.id);
    const { through } = z.strictObject({ through: id }).parse(req.query);
    res.json(await act(db => discussionPage(db, project, through), { project, readOnly: true }));
  });
  owner.post('/projects/:id/town-hall', async (req, res) => {
    const projectId = id.parse(req.params.id);
    const message = ownerMessage.parse(req.body);
    const postId = await act(db => workflow.postOwnerMessage(db, projectId, message), { project: projectId });
    res.status(201).json({ id: postId });
  });
  owner.post('/projects/:id/approve', async (req, res) => {
    const projectId = id.parse(req.params.id);
    const { revisionId, people, mailbox, review, department } = z.object({
      department: departmentApproval.optional(), revisionId: id, review: reviewer.optional(), people: staffing.default([]),
      mailbox: z.object({ repository: z.string(), repositoryId: z.number().int() }).optional() }).parse(req.body);
    if (mailbox) requireCondition(!local && options.mailbox?.repositoryId === mailbox.repositoryId &&
      options.mailbox.repository === mailbox.repository, 'GitHub destination changed. Review the plan again.');
    await act(db => workflow.approve(db, projectId, revisionId, people, mailbox, review, department), { project: projectId });
    res.json({ ok: true });
  });
  owner.post('/projects/:id/threads/:thread/recover', async (req, res) => {
    const projectId = id.parse(req.params.id), thread = id.parse(req.params.thread);
    const { confirmedAbsent, recoveryId } = z.object({ confirmedAbsent: z.boolean(), recoveryId: id }).parse(req.body);
    const destination = options.mailbox;
    requireCondition(!local && destination, 'GitHub handoffs are disabled');
    await act(db => recoverThread(db, destination, projectId, thread, recoveryId, confirmedAbsent));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/answer', async (req, res) => {
    const projectId = id.parse(req.params.id), body = z.object({ questionJob: id, answer: message }).parse(req.body);
    await act(db => workflow.answer(db, projectId, body.questionJob, body.answer), { project: projectId });
    res.json({ ok: true });
  });
  owner.post('/projects/:id/revise', async (req, res) => {
    const projectId = id.parse(req.params.id);
    const { feedback, setup } = z.object({ feedback: message, setup: projectSetup.optional() }).parse(req.body);
    requireCondition(!res.locals.phone || !setup?.direct, 'Use a signed-in browser to set a verification command.', 403);
    if (local && setup?.repository === 'local') {
      requireCondition(setup.runnerIds.length === 1 && setup.runnerIds[0] === localRunnerId, 'Local Git projects use the built-in runner', 422);
    }
    await act(db => workflow.requestRevision(db, projectId, feedback, setup), { project: projectId });
    res.json({ ok: true });
  });
  owner.post('/projects/:id/budget', async (req, res) => {
    const projectId = id.parse(req.params.id), change = budgetIncrease.parse(req.body);
    await act(db => workflow.raiseBudget(db, projectId, change), { project: projectId });
    res.json({ ok: true });
  });
  owner.post('/projects/:id/transfer/options', async (req, res) => {
    const project = id.parse(req.params.id), source = transferSource.parse(req.body);
    res.json(await act(db => workflow.transferOptions(db, project, source), { project }));
  });
  owner.post('/projects/:id/transfer', async (req, res) => {
    const project = id.parse(req.params.id), choice = transferRequest.parse(req.body);
    res.json(await act(db => workflow.transfer(db, project, choice), { project }));
  });
  owner.post('/projects/:id/retry', async (req, res) => {
    const projectId = id.parse(req.params.id);
    const { jobId, attempt } = z.object({ jobId: id, attempt: z.number().int().nonnegative().optional() }).parse(req.body);
    await act(db => workflow.retry(db, projectId, jobId, attempt), { project: projectId });
    res.json({ ok: true });
  });
  owner.post('/projects/:id/apply', async (req, res) => {
    requireCondition(local, 'Applying a local branch requires the local app', 404);
    await local.applyDelivery(id.parse(req.params.id));
    res.json({ ok: true });
  });
  owner.post('/projects/:id/cancel', async (req, res) => {
    const projectId = id.parse(req.params.id);
    await act(db => workflow.cancel(db, projectId), { project: projectId });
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
