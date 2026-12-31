import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.js';
import { githubSettings, type GitHubLogin } from '../src/server/github-login.js';
import { LocalStore } from '../src/server/local-store.js';

test('GitHub sign-in fails closed on partial configuration and requires a numeric owner ID', () => {
  assert.equal(githubSettings({}), undefined);
  const env = { SWARM_GITHUB_CLIENT_ID: 'test-app', SWARM_GITHUB_CLIENT_SECRET: 'secret' };
  assert.throws(() => githubSettings(env), /numeric/);
  assert.throws(() => githubSettings({ ...env, SWARM_GITHUB_OWNER_ID: 'login' }), /numeric/);
  assert.equal(githubSettings({ ...env, SWARM_GITHUB_OWNER_ID: '42' })?.ownerId, '42');
});

test('GitHub sign-in binds the browser, consumes state once and grants only the configured owner a Swarm session', async t => {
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
});
