import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { migrate } from '../src/server/db.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes } from '../src/shared/protocol.js';

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
for (const local of [true, false]) test('revoke only the reviewed computer queue · ' + (local ? 'local' : 'shared'),
  { skip: !local && !connectionString }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'swarm-revoke-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const schema = 'revoke_' + randomUUID().replaceAll('-', '');
    const pgStore = async () => {
      const admin = new pg.Pool({ connectionString });
      const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
      await admin.query('CREATE SCHEMA ' + schema);
      t.after(async () => {
        await pool.end();
        await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
        await admin.end();
      });
      await migrate(pool);
      return pool;
    };
    const db = local ? await LocalStore.open(home) : await pgStore();
    const registration = { name: 'Computer', publisher: true, slots: 1, timed: true as const,
      adapters: [{ name: 'reference', modes: [...agentModes] }] };
    if (db instanceof LocalStore) {
      await db.setLocalRunner(registration);
      t.after(() => db.stop());
    }
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const password = randomUUID();
    server.on('request', createApp(db, { origin, ownerPassword: password }));
    let cookie = '';
    async function request(path: string, body?: object, status?: number, token?: string) {
      const response = await fetch(origin + '/api/v1/' + path, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', origin, ...(token ? { Authorization: 'Bearer ' + token } : { cookie }) },
      });
      if (path === 'login') cookie = response.headers.get('set-cookie')!.split(';')[0];
      if (status) assert.equal(response.status, status, path);
      else assert.ok(response.ok, path + ' · ' + response.status);
      return response.json();
    }
    const enroll = async () => request('runner/enroll', { registration, code: (await request('enrollment-codes', {})).code });
    await request('login', { password });
    const first = await enroll(), second = await enroll();
    const base = 'runners/' + first.id;
    const preview = async () => ({ preview: (await request(base + '/control')).preview });
    const initial = await preview();
    await request('runners/' + second.id + '/revoke', initial, 409);
    await request(base + '/revoke', { preview: 'invalid' }, 422);
    if (local) {
      await request('runners/' + localRunnerId + '/revoke', {}, 409);
      await request(base + '/control', { ...initial, paused: true, version: 0 });
    } else {
      const { id } = await request('projects', { name: 'Delivery', repository: 'https://github.com/fixture/swarm',
        objective: 'Test the queue', branch: 'main', constraints: '', runnerIds: [first.id],
        lead: { runnerId: first.id, adapter: 'reference' }, publisherId: first.id });
      assert.ok(id);
      const queued = await preview();
      assert.ok((await request('runner/claim', {}, 200, first.token)).lease);
      await request(base + '/revoke', queued, 409);
    }
    await request(base + '/revoke', initial, 409);
    assert.equal((await request('runners')).find((r: { id: string }) => r.id === first.id).revoked, false);
    const current = await preview();
    await request(base + '/revoke', current, 200);
    await request(base + '/revoke', current, 409);
    await request('runner/claim', {}, 401, first.token);
    await request('runner/claim', {}, 200, second.token);
    await request('runners/' + second.id + '/revoke', {}, 200);
    await request('runner/claim', {}, 401, second.token);
  });
