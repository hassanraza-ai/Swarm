import { prepareSharedRoutines, reportMaintenance } from './maintenance.js';
import { ingestReply, scanReplies } from './github-replies.js';
import { githubIssues, issueSettings } from './github-issues.js';
import { flushPublication } from './mailbox.js';
import { githubSettings, pruneReportSessions } from './github-login.js';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from './app.js';
import { migrate, pool, transaction } from './db.js';
import { LocalStore } from './local-store.js';
import { reap, resumeAfterPublication } from './workflow.js';
import { configSchema, registration } from '../runner/config.js';
import { poll } from '../runner/poll.js';

const ownerPassword = process.env.SWARM_OWNER_PASSWORD || undefined;
const github = githubSettings(process.env);
const issueConfig = issueSettings(process.env);
const webhookKey = process.env.SWARM_ISSUES_WEBHOOK_SECRET;
delete process.env.SWARM_ISSUES_WEBHOOK_SECRET;
if (webhookKey && (!issueConfig || webhookKey.length < 32)) {
  throw new Error('Configure SWARM_ISSUES and a webhook secret of at least 32 characters.');
}
const webhook = issueConfig && webhookKey ? { repository: issueConfig.repository, repositoryId: issueConfig.repositoryId,
  installationId: issueConfig.installationId, secret: webhookKey } : undefined;
delete process.env.SWARM_ISSUES_PRIVATE_KEY;
delete process.env.SWARM_GITHUB_CLIENT_SECRET;
delete process.env.SWARM_OWNER_PASSWORD;
const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '127.0.0.1';
const origin = process.env.SWARM_ORIGIN ?? 'http://127.0.0.1:' + port;
const url = new URL(origin);
const isLoopback = (name: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(name);
if (url.origin !== origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname)))) {
  throw new Error('SWARM_ORIGIN must be an HTTPS origin, or an HTTP loopback origin for development');
}
const storage = process.env.SWARM_STORAGE ?? (process.env.DATABASE_URL || process.env.PGHOST ? 'postgres' : 'local');
if (storage !== 'local' && storage !== 'postgres') throw new Error('SWARM_STORAGE must be local or postgres');
const authRequired = storage === 'postgres' || url.protocol === 'https:' || !isLoopback(host);
if ((authRequired && !ownerPassword && !github) || (ownerPassword && (ownerPassword.length < 16 || ownerPassword.length > 1024))) {
  throw new Error('Configure GitHub sign-in or set SWARM_OWNER_PASSWORD to a password of at least 16 characters');
}
if (issueConfig && storage !== 'postgres') throw new Error('GitHub issue handoffs need a PostgreSQL coordinator.');
const mailbox = issueConfig && githubIssues(issueConfig);
const home = resolve(process.env.SWARM_HOME ?? join(homedir(), 'Swarm'));
const local = storage === 'local' ? await LocalStore.open(home) : undefined;
if (local) await local.transaction('catalog', db => pruneReportSessions(db, github));
else {
  await migrate(pool);
  await transaction(pool, db => pruneReportSessions(db, github));
}
const app = createApp(local ?? pool, { ownerPassword, github, origin, mailbox, webhook });
const web = resolve('dist/web');
app.use(express.static(web, { index: false, dotfiles: 'deny' }));
app.get(['/', '/projects/:id', '/runners', '/employees', '/board'], (_req, res) => res.sendFile('index.html', { root: web }));

const protocolHost = host === '::1' ? '[::1]' : host === 'localhost' ? 'localhost' : '127.0.0.1';
const adapter = process.env.SWARM_LOCAL_ADAPTER ?? 'codex';
const adaptersFile = process.env.SWARM_LOCAL_ADAPTERS_FILE;
const localConfig = local ? configSchema.parse({
  server: 'http://' + protocolHost + ':' + port,
  name: 'This computer', publisher: true, slots: Number(process.env.SWARM_LOCAL_SLOTS ?? 1), workRoot: join(home, 'runner'),
  adapters: adaptersFile ? JSON.parse(await readFile(adaptersFile, 'utf8')) : [{ name: adapter, builtin: adapter }],
}) : undefined;
const credential = local && localConfig ? await local.setLocalRunner(registration(localConfig)) : undefined;
const shutdown = new AbortController();
const server = app.listen(port, host, () => {
  console.log('Swarm is available at ' + origin);
  if (local) console.log('Project packages: ' + local.projectsRoot);
});
let runner: Promise<void> | undefined;
if (localConfig && credential) {
  server.once('listening', () => {
    runner = poll(localConfig, credential, shutdown.signal).catch(error => console.error('Built-in runner failed', error));
  });
}
let publishing = false;
const publisher = mailbox ? setInterval(async () => {
  if (publishing || shutdown.signal.aborted) return;
  publishing = true;
  try {
    await flushPublication(pool, mailbox, resumeAfterPublication);
    if (webhook) await ingestReply(pool, mailbox);
  }
  catch { console.error('Could not process a GitHub handoff. Check database connectivity.'); }
  finally { publishing = false; }
}, 3000) : undefined;
let scanning = false;
const scanner = webhook && mailbox ? setInterval(async () => {
  if (scanning || shutdown.signal.aborted) return;
  scanning = true;
  try { await scanReplies(pool, mailbox); }
  catch { console.error('GitHub comment recovery paused. Check issue access and connectivity.'); }
  finally { scanning = false; }
}, 30_000) : undefined;
let sweeping = false;
const sweep = setInterval(async () => {
  if (sweeping || shutdown.signal.aborted) return;
  sweeping = true;
  try {
    if (local) await local.sweep(shutdown.signal);
    else await transaction(pool, reap);
  } catch (error) { reportMaintenance('Lease sweep failed.', error); }
  finally { sweeping = false; }
}, 10_000);
sweep.unref();
let preparing = false;
const routines = setInterval(async () => {
  if (preparing || shutdown.signal.aborted) return;
  preparing = true;
  const now = Date.now();
  try {
    if (local) await local.prepareRoutines(now, shutdown.signal);
    else await prepareSharedRoutines(pool, now, shutdown.signal);
  } catch (error) { reportMaintenance('Could not prepare recurring proposals.', error); }
  finally { preparing = false; }
}, 30_000);
routines.unref();
function stop() {
  clearInterval(routines);
  if (shutdown.signal.aborted) return;
  clearInterval(sweep);
  clearInterval(scanner);
  clearInterval(publisher);
  shutdown.abort();
  server.close(() => {
    void Promise.allSettled([runner, local?.stop(), pool.end()]).finally(() => {
      if (process.connected) process.disconnect?.();
    });
  });
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, stop);
if (process.send) {
  process.on('message', message => { if (message === 'shutdown') stop(); });
  process.once('disconnect', stop);
}
