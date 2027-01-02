// Run after npm run build. All database addresses come from new loopback-only
// Docker containers. Ignore the user's coordinator settings and credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createApp } from '../dist/server/app.js';
import { migrate } from '../dist/server/db.js';
import { agentModes } from '../dist/shared/protocol.js';

const prior = process.argv[2];
const baseline = prior ? {
  migrate: (await import(pathToFileURL(resolve(prior, 'server/db.js')))).migrate,
  createApp: (await import(pathToFileURL(resolve(prior, 'server/app.js')))).createApp,
} : { migrate, createApp };
const containers = [], pools = new Set(), servers = new Set();
const docker = (args, input) => execFileSync('docker', args, { input, timeout: 60000 });
const database = 'swarm_restore_drill';
async function cluster() {
  const password = randomUUID();
  const id = docker(['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=' + password,
    '-e', 'POSTGRES_DB=' + database, '-p', '127.0.0.1::5432', 'postgres:17-alpine']).toString().trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  containers.push(id);
  const port = docker(['port', id, '5432/tcp']).toString().trim().match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port);
  const config = { host: '127.0.0.1', port: Number(port), database, user: 'postgres', password, ssl: false };
  const open = () => {
    const pool = new pg.Pool({ ...config, connectionTimeoutMillis: 3000 });
    pools.add(pool);
    return pool;
  };
  const db = open();
  for (let n = 0; ; n++) {
    try { await db.query('SELECT 1'); break; }
    catch (err) { if (n >= 80) throw err; await delay(250); }
  }
  return { id, db, open, seal(name = database) {
    return spawnSync(process.execPath, ['dist/server/seal-restore.js', '--seal-offline', name], {
      env: { PGHOST: config.host, PGPORT: port, PGUSER: config.user, PGPASSWORD: password, PGDATABASE: database },
      encoding: 'utf8', timeout: 30000,
    });
  } };
}

async function stop(db) {
  await db.end();
  pools.delete(db);
}

async function start(db, make = createApp) {
  const password = randomUUID();
  const origin = 'https://' + randomUUID() + '.invalid';
  const server = make(db, { origin, ownerPassword: password }).listen(0, '127.0.0.1');
  servers.add(server);
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/';
  let cookie;
  async function call(path, body, { token, session = cookie, status } = {}) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', Origin: path.startsWith('phone/') ? 'capacitor://localhost' : origin,
        ...(token ? { Authorization: 'Bearer ' + token } : session && { Cookie: session }) },
    });
    assert.ok(status ? response.status === status : response.ok, path + ' returned ' + response.status);
    if (path === 'login' && response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  await call('login', { password });
  return { call, cookie, password, async close() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    servers.delete(server);
  } };
}

const registration = { name: 'Test computer', timed: true, publisher: true, slots: 1,
  adapters: [{ name: 'reference', modes: agentModes }] };
const page = label => ({ action: 'create', title: 'Internal guide', body: label,
  generation: 1, source: 'Drill', expiresAt: new Date(Date.now() + 86400000).toISOString() });
async function create(server, label) {
  const { call } = server;
  const runner = await call('runner/enroll', { ...await call('enrollment-codes', {}), registration });
  const { id } = await call('projects', { name: label, repository: 'https://github.com/fixture/swarm', branch: 'main',
    objective: 'Test an upgrade', constraints: '', runnerIds: [runner.id],
    lead: { runnerId: runner.id, adapter: 'reference' }, publisherId: runner.id });
  const path = 'projects/' + id;
  await call(path + '/wiki', page(label));
  const { credential } = await call('phone/connect', { name: 'Phone', code: (await call('phones/code', {})).code });
  await call('phone/workspace', undefined, { token: credential });
  const { proof } = await call('runner/pair', registration);
  const { code } = await call('enrollment-codes', {});
  const phoneCode = (await call('phones/code', {})).code;
  const claim = await call('runner/claim', {}, { token: runner.token });
  assert.equal(claim.job.project.id, id);
  return { ...server, path, id, label, runner, proof, code, credential, phoneCode, claim };
}

async function deny(call, other) {
  const status = 401;
  await call('projects', undefined, { session: other.cookie, status });
  await call('login', { password: other.password }, { status });
  await call('runner/enroll', { code: other.code, registration }, { status });
  await call('runner/pair/confirm', {}, { token: other.proof, status });
  await call('runner/claim', {}, { token: other.runner.token, status });
  await call('runner/jobs/' + other.claim.job.id + '/heartbeat', { lease: other.claim.lease },
    { token: other.runner.token, status });
  await call('phone/connect', { code: other.phoneCode, name: 'Other' }, { status });
  await call('phone/workspace', undefined, { token: other.credential, status });
}

async function contents(call, self, other) {
  assert.equal((await call(self.path)).project.setup.name, self.label);
  await call(other.path, undefined, { status: 404 });
  for (const route of [self.path + '/wiki/search', 'runbooks/company/search']) {
    const pages = JSON.stringify(await call(route, { includeUnverified: true }));
    assert.ok(pages.includes(self.label) && !pages.includes(other.label));
  }
  assert.ok(!JSON.stringify(await call('projects')).includes(other.label));
}

async function drill() {
  const a = await cluster(), b = await cluster();
  await baseline.migrate(a.db);
  await migrate(b.db);
  const first = await create(await start(a.db, baseline.createApp), 'Alpine');
  const second = await create(await start(b.db), 'Birch');
  const history = await first.call(first.path + '/history');
  assert.ok(history.events.length);
  await first.close();
  await migrate(a.db);
  await migrate(a.db);
  const upgraded = await start(a.db);
  assert.deepEqual(await upgraded.call(first.path + '/history'), history);
  for (const [owner, self, other] of [[upgraded, first, second], [second, second, first]]) {
    await owner.call('runbooks/company', page(self.label));
    await deny(owner.call, other);
    await contents(owner.call, self, other);
  }
  console.log('Two isolated coordinators passed credential, lease, room, wiki and company runbook checks.');
  console.log(prior ? 'Earlier build upgraded with exact history.' : 'Current schema migration repeated with exact history.');

  const preview = await upgraded.call('company/control');
  await upgraded.call('company/control', { paused: true, version: preview.version, preview: preview.preview,
    keep: { id: first.id, generation: 1 } });
  // Include interrupted mailbox states and grants in the snapshot without any external service.
  await a.db.query(`INSERT INTO github_threads(id,project_id,generation,task_id,repository,repository_id,title,brief,state,attempt)
    SELECT gen_random_uuid(),$1,1,s,'fixture/private','43','test','body',s,gen_random_uuid()
    FROM unnest(ARRAY['queued','working','reconcile','uncertain','posted']) s`, [first.id]);
  await a.db.query(`INSERT INTO recurring_work VALUES ($1,gen_random_uuid(),1,1,2,'later','active','test')`, [first.id]);
  await a.db.query('INSERT INTO wiki_grants(project_id,job_id,version) VALUES($1,$2,gen_random_uuid())',
    [first.id, first.claim.job.id]);
  await a.db.query(`INSERT INTO github_challenges VALUES('state','challenge',now()+interval '5 minutes');
    INSERT INTO report_sessions VALUES('ticket','11','viewer',now()+interval '1 hour');
    INSERT INTO sessions VALUES('owner',now()+interval '1 hour');
    INSERT INTO github_sessions VALUES('owner','12','owner')`);
  await upgraded.close();
  const dump = docker(['exec', a.id, 'pg_dump', '-U', 'postgres', '-Fc', '--no-owner', '--no-acl', database]);
  const copy = await cluster();
  docker(['exec', '-i', copy.id, 'pg_restore', '-U', 'postgres', '--no-owner', '--no-acl', '--exit-on-error',
    '-d', database], dump);
  const active = await copy.db.connect();
  assert.equal(copy.seal().status, 1, 'Other clients must prevent sealing');
  active.release();
  // A late failure must roll back credential revocations and the pause together.
  await copy.db.query(`ALTER TABLE github_threads ADD CONSTRAINT drill_failure CHECK
    (NOT (task_id='queued' AND state='uncertain'))`);
  await stop(copy.db);
  assert.equal(copy.seal('swarm_restore_wrong').status, 1);
  assert.equal(copy.seal().status, 1, 'Failed updates must abort the seal');
  const repair = copy.open();
  assert.ok((await repair.query('SELECT 1 FROM sessions')).rowCount);
  assert.equal((await repair.query('SELECT 1 FROM runners WHERE NOT revoked')).rowCount, 1);
  assert.equal((await repair.query('SELECT version FROM company_control')).rows[0].version, preview.version + 1);
  await repair.query('ALTER TABLE github_threads DROP CONSTRAINT drill_failure');
  await stop(repair);
  const sealed = copy.seal();
  assert.equal(sealed.status, 0, sealed.stderr);
  const summary = JSON.parse(sealed.stdout);
  assert.equal(summary.revokedRunners, 1);
  assert.equal(summary.stoppedSchedules, 1);
  assert.equal(summary.interruptedJobs, 1);
  assert.equal(summary.receiptsToCheck, 4);
  const restored = copy.open();
  await migrate(restored);
  for (const table of ['sessions', 'github_sessions', 'github_challenges', 'report_sessions', 'phone_codes',
    'phones', 'enrollment_codes', 'device_pairings', 'wiki_grants']) {
    assert.equal((await restored.query('SELECT 1 FROM ' + table)).rowCount, 0, table);
  }
  assert.equal((await restored.query("SELECT 1 FROM github_threads WHERE state='uncertain' AND attempt IS NOT NULL")).rowCount, 4);
  assert.equal((await restored.query("SELECT 1 FROM github_threads WHERE state='posted'")).rowCount, 1);
  assert.equal((await restored.query("SELECT 1 FROM recurring_work WHERE state='stopped'")).rowCount, 1);
  assert.equal((await restored.query("SELECT 1 FROM jobs WHERE status='failed' AND lease_hash IS NULL AND lease_until IS NULL")).rowCount, 1);
  const recovered = await start(restored);
  await deny(recovered.call, first);
  await recovered.call('workspace', undefined, { session: upgraded.cookie, status: 401 });
  await recovered.call('login', { password: upgraded.password }, { status: 401 });
  await contents(recovered.call, first, second);
  const control = await recovered.call('company/control');
  assert.ok(control.paused && !control.keep && !control.active && !control.queued);
  const events = (await recovered.call(first.path + '/history')).events;
  assert.match(JSON.stringify(events[0]), /Offline restore/);
  assert.deepEqual(events.slice(1), history.events);
  const fresh = await recovered.call('runner/enroll', { ...await recovered.call('enrollment-codes', {}), registration });
  assert.equal(await recovered.call('runner/claim', {}, { token: fresh.token }), null);
  await recovered.call('company/control', { version: control.version, paused: false });
  const newRoom = await recovered.call('projects', { name: 'Restart', repository: 'https://github.com/fixture/swarm',
    branch: 'main', objective: 'Resumed by owner', constraints: '', runnerIds: [fresh.id],
    lead: { runnerId: fresh.id, adapter: 'reference' }, publisherId: fresh.id });
  const lease = await recovered.call('runner/claim', {}, { token: fresh.token });
  assert.equal(lease.job.project.id, newRoom.id);
  await contents(second.call, second, first);
  assert.equal((await a.db.query('SELECT 1 FROM runners WHERE NOT revoked')).rowCount, 1);
  console.log('Fresh pg_restore passed offline checks, full pause, old credential denial, receipt holds and history comparison.');
}

try { await drill(); }
finally {
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  await Promise.allSettled([...pools].map(pool => pool.end()));
  for (const id of containers) docker(['stop', '-t', '2', id]);
}
