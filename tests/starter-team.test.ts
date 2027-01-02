import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { directory } from '../src/server/employees.js';
import { LocalStore } from '../src/server/local-store.js';
import { createStarterTeam, starterRequest } from '../src/server/starter-team.js';
import { teams } from '../src/server/teams.js';
import { draftTeam, hiringOrder, presets } from '../src/shared/starter-team.js';

test('five editable presets have valid reporting lines and cannot include project access or credentials', () => {
  assert.deepEqual(presets.map(team => team.name), ['Solo assistant', 'Startup', 'Web agency', 'Software team', 'Research lab']);
  for (const preset of presets) {
    const name = preset.positions[0].name;
    const draft = draftTeam(preset, [{ name: name.toUpperCase() }, { name: name + ' 2' }]);
    assert.equal(draft.positions[0].name, name + ' 3');
    assert.equal(preset.positions[0].name, name);
    const order = hiringOrder(draft);
    assert.ok(Array.isArray(order));
    assert.equal(order.length, draft.positions.length);
    const body = { ...draft, confirm: true };
    assert.deepEqual(starterRequest.parse(body), body);
    for (const extra of [{ confirm: false }, { provider: 'cli' }, { project: randomUUID() }, { members: [] },
      { positions: [{ ...draft.positions[0], token: 'private' }] }, { positions: Array(25).fill(draft.positions[0]) }]) {
      assert.equal(starterRequest.safeParse({ ...body, ...extra }).success, false);
    }
  }
});

const draft = {
  name: 'Reports', positions: [
    { name: 'Uma', title: 'Analyst', manager: 2 },
    { name: 'Chris', title: 'Reviewer', manager: null },
    { name: 'Dara', title: 'Lead', manager: null },
  ], reviewer: 1,
};
type Run = <T>(work: (db: Database) => Promise<T>) => Promise<T>;
async function exercise(run: Run) {
  const create = (name: string) => run(db => createStarterTeam(db, { ...draft, name }));
  for (const change of [{ reviewer: 3 }, { positions: [draft.positions[0]], reviewer: null }, { positions: [{ ...draft.positions[1], manager: 0 }], reviewer: null },
    { positions: [draft.positions[0], draft.positions[1], { ...draft.positions[2], manager: 0 }] },
    { positions: [draft.positions[0], { ...draft.positions[1], name: 'ＵＭＡ' }, draft.positions[2]] }]) {
    await assert.rejects(run(db => createStarterTeam(db, { ...draft, ...change })), /reviewer|reporting|different name/);
  }
  assert.deepEqual(await run(directory), []);
  const results = await Promise.allSettled([create(draft.name), create('ＲＥＰＯＲＴＳ')]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  const [team] = await run(teams);
  const people = await run(directory);
  assert.equal(people.length, 3);
  const id = (name: string) => people.find(person => person.name === name)!.id;
  assert.equal(people.find(person => person.id === id('Uma'))!.managerId, id('Dara'));
  assert.deepEqual(team.members, [id('Uma'), id('Dara')]);
  assert.equal(team.reviewerId, id('Chris'));
  await assert.rejects(create('reports'), /already a saved team/);
  assert.deepEqual(await run(directory), people);
  assert.deepEqual(await run(teams), [team]);
  return { people, team };
}

test('local starter teams survive restart and a conflicting team name rolls back every new hire', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-starter-'));
  let store = await LocalStore.open(root);
  try {
    const run: Run = work => store.transaction('catalog', work);
    const { people, team } = await exercise(run);
    await store.stop();
    store = await LocalStore.open(root);
    assert.deepEqual(await run(directory), people);
    assert.deepEqual(await run(teams), [team]);
    assert.deepEqual(await store.summaries(), []);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('PostgreSQL starter teams serialize concurrent hires and require an owner session', { skip: !connectionString }, async () => {
  const schema = 'starter_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const run: Run = work => transaction(pool, work);
    await exercise(run);
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const password = randomUUID();
    server.on('request', createApp(pool, { origin, ownerPassword: password }));
    const send = (path: string, body: object, cookie = '', source = origin) => fetch(origin + '/api/v1/' + path, {
      method: 'POST', headers: { origin: source, cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const url = 'team-templates/start';
    const body = { ...draftTeam(presets[0], []), confirm: true };
    assert.equal((await send(url, body)).status, 401);
    const login = await send('login', { password });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await send(url, body, cookie, 'https://other.invalid')).status, 403);
    assert.equal((await send(url, { ...body, confirm: false }, cookie)).ok, false);
    assert.equal((await send(url, body, cookie)).status, 201);
    assert.equal((await run(directory)).length, 4);
    assert.equal((await run(teams)).length, 2);
    assert.equal((await pool.query('SELECT id FROM projects')).rowCount, 0);
    assert.equal((await pool.query('SELECT id FROM jobs')).rowCount, 0);
  } finally {
    server.closeAllConnections();
    server.close();
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
