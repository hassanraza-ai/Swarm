import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { migrate, transaction } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { githubSettings, pruneReportSessions, type GitHubLogin } from '../src/server/github-login.js';
import { LocalStore } from '../src/server/local-store.js';

test('GitHub sign-in fails closed on partial configuration and requires a numeric owner ID', () => {
  assert.equal(githubSettings({}), undefined);
  const env = { SWARM_GITHUB_CLIENT_ID: 'test-app', SWARM_GITHUB_CLIENT_SECRET: 'secret' };
  assert.throws(() => githubSettings(env), /numeric/);
  assert.throws(() => githubSettings({ ...env, SWARM_GITHUB_OWNER_ID: 'login' }), /numeric/);
  const owner = { ...env, SWARM_GITHUB_OWNER_ID: '42' };
  assert.equal(githubSettings(owner)?.ownerId, '42');
  assert.equal(githubSettings(owner)?.reportViewerIds, undefined);
  assert.throws(() => githubSettings({ SWARM_GITHUB_REPORT_VIEWER_IDS: '7' }), /numeric/);
  for (const list of ['42', '07', '7,7', '0', '7,', 'owner', '9007199254740992']) {
    assert.throws(() => githubSettings({ ...owner, SWARM_GITHUB_REPORT_VIEWER_IDS: list }), /REPORT_VIEWER_IDS/);
  }
  assert.deepEqual(githubSettings({ ...owner, SWARM_GITHUB_REPORT_VIEWER_IDS: '7, 18' })?.reportViewerIds, ['7', '18']);
});

test('GitHub sign-in binds browser and role, consumes state once and restricts viewers to the report', async t => {
  const home = await mkdtemp(join(tmpdir(), 'swarm-login-'));
  const store = await LocalStore.open(home);
  const origin = 'https://office.example';
  let id = 42, challenge = '', calls = 0;
  const github: GitHubLogin = {
    ownerId: '42', clientId: 'test-app', clientSecret: 'private-value',
    request: async (url, init) => {
      calls++;
      assert.equal(init?.redirect, 'error');
      if (url === 'https://github.com/login/oauth/access_token') {
        const params = init.body as URLSearchParams;
        assert.equal(params.get('client_secret'), github.clientSecret);
        assert.equal(params.get('redirect_uri'), origin + '/api/v1/auth/github/callback');
        assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'), challenge);
        return Response.json({ access_token: 'short-lived-token' });
      }
      assert.equal(url, 'https://api.github.com/user');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer short-lived-token');
      return Response.json({ id, login: 'fixture-owner' });
    },
  };
  const server = createApp(store, { origin, github }).listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await store.stop();
    await rm(home, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const request = (path: string, cookie = '', method = 'GET') => fetch('http://127.0.0.1:' + address.port + '/api/v1/' + path,
    { method, headers: { cookie, origin }, redirect: 'manual' });
  async function begin() {
    const response = await request('auth/github');
    const location = new URL(response.headers.get('location')!);
    assert.equal(location.origin, 'https://github.com');
    assert.equal(location.searchParams.get('client_id'), github.clientId);
    assert.ok(!location.href.includes(github.clientSecret));
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    challenge = location.searchParams.get('code_challenge')!;
    const cookie = response.headers.get('set-cookie')!;
    assert.match(cookie, /^__Host-swarm-verifier=.*HttpOnly.*Secure.*SameSite=Lax/);
    return { cookie: cookie.split(';')[0], path: 'auth/github/callback?code=ok&state=' + location.searchParams.get('state') };
  }
  assert.deepEqual(await (await request('auth/methods')).json(), { password: false, github: true });
  assert.equal((await request('workspace')).status, 401);
  assert.equal((await request('login', '', 'POST')).status, 404);
  const pending = await begin();
  assert.equal((await request(pending.path)).headers.get('location'), '/?signin=failed');
  assert.equal((await request(pending.path + 'x', pending.cookie)).headers.get('location'), '/?signin=failed');
  assert.equal(calls, 0);
  const results = await Promise.all([request(pending.path, pending.cookie), request(pending.path, pending.cookie)]);
  const success = results.find(response => response.headers.get('location') === '/');
  assert.ok(success);
  assert.equal(results.filter(response => response.headers.get('location') === '/?signin=failed').length, 1);
  assert.equal(calls, 2);
  const cookie = success.headers.getSetCookie().find(value => value.startsWith('__Host-swarm='))!;
  assert.match(cookie, /HttpOnly.*Secure.*SameSite=Strict/);
  assert.ok(!cookie.includes('short-lived-token'));
  const session = cookie.split(';')[0];
  const workspace = await (await request('workspace', session)).json();
  assert.equal(workspace.githubLogin, 'fixture-owner');
  github.ownerId = '9';
  assert.equal((await request('projects', session)).status, 401);
  github.ownerId = '42';
  assert.equal((await request('logout', session, 'POST')).status, 200);
  assert.equal((await request('workspace', session)).status, 401);
  id = 7;
  const wrong = await begin();
  const refused = await request(wrong.path, wrong.cookie);
  assert.equal(refused.headers.get('location'), '/?signin=failed');
  assert.ok(!refused.headers.get('set-cookie')?.includes('__Host-swarm='));
  const expired = await begin();
  await store.transaction('catalog', db => db.query("UPDATE github_challenges SET expires_at='2000-01-01T00:00:00.000Z'"));
  assert.equal((await request(expired.path, expired.cookie)).headers.get('location'), '/?signin=failed');
  assert.equal(calls, 4);
  github.reportViewerIds = ['7'];
  const beginViewer = await begin();
  const viewer = await request(beginViewer.path, beginViewer.cookie);
  assert.equal(viewer.headers.get('location'), '/');
  const ticket = viewer.headers.getSetCookie().find(value => value.startsWith('__Host-swarm='))!.split(';')[0];
  assert.deepEqual(await (await request('workspace', ticket)).json(),
    { role: 'report-viewer', local: false, signIn: true, githubLogin: 'fixture-owner' });
  assert.equal((await request('company/digest', ticket)).status, 200);
  for (const route of ['company/usage', 'workspace/activity', 'department', 'projects', 'projects/hidden/wiki/sharing',
    'projects/' + randomUUID() + '/town-hall/history?through=' + randomUUID(),
    'runners', 'employees', 'phones', 'runbooks', 'board', 'company/control', 'team-templates']) {
    assert.equal((await request(route, ticket)).status, 403, route);
  }
  for (const route of ['phones/code', 'employees', 'company/digest', 'company/control', 'runbooks/company/search',
    'projects/hidden/approve', 'enrollment-codes', 'team-templates/start']) {
    assert.equal((await request(route, ticket, 'POST')).status, 403, route);
  }
  assert.equal((await store.transaction('catalog', db => db.query('SELECT * FROM sessions'))).rowCount, 0);
  await store.transaction('catalog', db => pruneReportSessions(db, github));
  assert.equal((await request('company/digest', ticket)).status, 200);
  github.reportViewerIds = [];
  assert.equal((await request('company/digest', ticket)).status, 401);
  github.ownerId = '7';
  assert.equal((await request('projects', ticket)).status, 401);
  await store.transaction('catalog', db => pruneReportSessions(db, github));
  github.ownerId = '42';
  github.reportViewerIds = ['7'];
  assert.equal((await request('company/digest', ticket)).status, 401);
  const second = await begin();
  const fresh = await request(second.path, second.cookie + '; ' + ticket);
  const other = fresh.headers.getSetCookie().find(value => value.startsWith('__Host-swarm='))!.split(';')[0];
  assert.equal((await request('company/digest', ticket)).status, 401);
  assert.equal((await request('company/digest', other)).status, 200);
  assert.equal((await request('logout', other, 'POST')).status, 200);
  assert.equal((await request('company/digest', other)).status, 401);
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('report sessions are separate from password owners on PostgreSQL, including after migration and role changes', {
  skip: !connectionString,
}, async () => {
  const schema = 'viewer_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const origin = 'https://workspace.test';
  const github: GitHubLogin = { ownerId: '42', clientId: 'app', clientSecret: 'fixture', reportViewerIds: ['7', '8'],
    request: async url => Response.json(url === 'https://api.github.com/user'
      ? { id: 7, login: 'report-reader' } : { access_token: 'test-access' }) };
  const server = createApp(pool, { origin, github, ownerPassword: 'password-fixture' }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const request = (path: string, cookie = '', body?: object) =>
      fetch('http://127.0.0.1:' + address.port + '/api/v1/' + path, { method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body), headers: { cookie, origin, 'Content-Type': 'application/json' }, redirect: 'manual' });
    const ticket = (res: Response) => res.headers.getSetCookie().find(v => v.startsWith('__Host-swarm='))!.split(';')[0];
    const login = async () => {
      const begin = await request('auth/github');
      const state = new URL(begin.headers.get('location')!).searchParams.get('state');
      return ticket(await request('auth/github/callback?code=ok&state=' + state, begin.headers.get('set-cookie')!.split(';')[0]));
    };
    const owner = ticket(await request('login', '', { password: 'password-fixture' }));
    const viewer = await login();
    await migrate(pool);
    assert.equal((await pool.query('SELECT * FROM sessions')).rowCount, 1);
    assert.equal((await request('projects', owner)).status, 200);
    assert.equal((await request('projects', viewer)).status, 403);
    assert.equal((await request('phones/code', viewer, {})).status, 403);
    assert.equal((await request('company/digest', viewer)).status, 200);
    await pool.query("UPDATE report_sessions SET expires_at=now()-interval '1 minute'");
    assert.equal((await request('workspace', viewer)).status, 401);
    const next = await login();
    github.reportViewerIds = ['8'];
    await transaction(pool, db => pruneReportSessions(db, github));
    github.reportViewerIds = ['8', '7'];
    assert.equal((await request('company/digest', next)).status, 401);
    assert.equal((await request('projects', owner)).status, 200);
    assert.equal((await pool.query('SELECT * FROM report_sessions')).rowCount, 0);
  } finally {
    server.closeAllConnections();
    server.close();
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
