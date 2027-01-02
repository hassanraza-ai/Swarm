import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { hash, postOwnerMessage } from '../src/server/workflow.js';
import { createApp } from '../src/server/app.js';
import { migrate, transaction, type Database } from '../src/server/db.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { discussionPage, ownerActor, postsAfter, savePost } from '../src/server/town-hall.js';
import { agentModes } from '../src/shared/protocol.js';

const stamp = new Date('2026-06-01T00:00:00.000Z');
type Run = <T>(work: (db: Database) => Promise<T>, readOnly?: boolean) => Promise<T>;

async function exercise(run: Run, project: string, foreign: string) {
  const ids = Array.from({ length: 53 }, () => randomUUID()).sort().reverse();
  await run(async db => {
    for (const [i, id] of ids.entries()) {
      await savePost(db, project, i < 25 ? 2 : 1, ownerActor, { text: 'Message ' + i, replyTo: null }, id, stamp);
    }
  });
  const read = (through: string) => run(db => discussionPage(db, project, through), true);
  const after = (cursor: string) => run(db => postsAfter(db, project, cursor), true);
  const batch = await after(ids[52]);
  assert.deepEqual(batch.map(post => post.id), ids.slice(28, 52).reverse());
  const following = await after(batch.at(-1)!.id);
  assert.deepEqual(following.map(post => post.id), ids.slice(4, 28).reverse());
  assert.deepEqual(await after(ids[0]), []);
  await assert.rejects(after(foreign), /outside this project/);
  await assert.rejects(after(randomUUID()), /outside this project/);
  const first = await read(ids[0]);
  assert.equal(first.posts.length, 25);
  assert.equal(first.older, ids[25]);
  const reply = randomUUID();
  await run(db => savePost(db, project, 2, ownerActor, { text: 'Newer reply', replyTo: ids[49] }, reply));
  const current = await read(reply);
  assert.equal(current.posts[0].replyTo, ids[49]);
  assert.deepEqual(await read(ids[0]), first);
  const next = await read(first.older);
  const last = await read(next.older!);
  assert.equal(last.older, null);
  const posts = [...first.posts, ...next.posts, ...last.posts];
  assert.deepEqual(posts.map(post => post.id), ids);
  assert.ok(posts.every((post, i) => post.text === 'Message ' + i && post.generation === (i < 25 ? 2 : 1)));
  await assert.rejects(read(foreign), /position is unavailable/);
  await assert.rejects(read(randomUUID()), /position is unavailable/);
  return { first, through: ids[0] };
}

test('SQLite preserves history and owner send receipts across package restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-posts-'));
  let store = await LocalStore.open(root);
  try {
    await store.setLocalRunner({ name: 'Local', timed: true, slots: 1, publisher: true,
      adapters: [{ name: 'demo', modes: [...agentModes] }] });
    const create = (name: string) => store.createProject({ name, branch: 'main', repository: 'local',
      lead: { runnerId: localRunnerId, adapter: 'demo' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      objective: 'Read history', constraints: '', limits: { attempts: 4, minutes: 5 } });
    const project = await create('Window'), other = await create('Other');
    const foreign = randomUUID();
    await store.transaction({ project: other }, db => savePost(db, other, 1, ownerActor,
      { text: 'Other project', replyTo: null }, foreign, stamp));
    const run: Run = (work, readOnly = false) => store.transaction({ project, readOnly }, work);
    const { first, through } = await exercise(run, project, foreign);
    const receipt = { id: randomUUID(), projectId: project, generation: 1 };
    const message = { text: 'Confirmed', replyTo: through, receipt };
    assert.equal(await run(db => postOwnerMessage(db, project, message)), receipt.id);
    await assert.rejects(store.transaction({ project: other }, db => postOwnerMessage(db, other,
      { text: message.text, receipt })), /different post/);
    const { rows: [job] } = await run(db => db.query('SELECT id FROM jobs WHERE project_id=$1', [project]), true);
    await assert.rejects(run(db => postOwnerMessage(db, project,
      { ...message, receipt: { ...receipt, id: job.id } })), /different post/);
    await store.stop();
    store = await LocalStore.open(root);
    const marker = store.activity.current;
    assert.deepEqual(await run(db => discussionPage(db, project, through), true), first);
    assert.equal(await run(db => postOwnerMessage(db, project, message)), receipt.id);
    assert.equal(store.activity.current, marker);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('PostgreSQL scopes owner history and concurrent send receipts to a single project', { skip: !connectionString }, async () => {
  const schema = 'archive_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    const run: Run = work => transaction(pool, work);
    const project = randomUUID(), other = randomUUID(), foreign = randomUUID();
    await run(async db => {
      for (const id of [project, other]) {
        await db.query("INSERT INTO projects(id, setup, phase) VALUES($1,$2,'review')", [id, { name: 'Archive' }]);
      }
      await savePost(db, other, 1, ownerActor, { text: 'Private', replyTo: null }, foreign, stamp);
    });
    const { first, through } = await exercise(run, project, foreign);
    // Older PostgreSQL rows can have more precision than a JS Date. A read
    // using a rounded cursor would keep returning the last seen reply.
    await pool.query("UPDATE town_hall_posts SET created_at=created_at + interval '123 microseconds' WHERE project_id=$1", [project]);
    const newest = first.posts[0].id;
    const newer = await run(db => postsAfter(db, project, newest));
    assert.equal(newer.length, 1);
    assert.equal(newer[0].text, 'Newer reply');
    assert.deepEqual(await run(db => postsAfter(db, project, newer[0].id)), []);
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const password = randomUUID();
    server.on('request', createApp(pool, { origin, ownerPassword: password,
      github: { ownerId: '42', clientId: 'fixture', clientSecret: 'fixture', reportViewerIds: ['7'] } }));
    const path = origin + '/api/v1/projects/' + project + '/town-hall/history?through=';
    assert.equal((await fetch(path + through)).status, 401);
    // A valid report-only session cannot even use known project and post IDs.
    const token = randomBytes(32).toString('base64url');
    await pool.query("INSERT INTO report_sessions(token_hash,user_id,login,expires_at) VALUES($1,'7','reader',$2)",
      [hash(token), new Date(Date.now() + 60000)]);
    const viewer = { cookie: 'swarm-session=' + token };
    assert.equal((await fetch(origin + '/api/v1/company/digest', { headers: viewer })).status, 200);
    assert.equal((await fetch(path + through, { headers: viewer })).status, 403);
    assert.equal((await fetch(origin + '/api/v1/projects/' + project + '/town-hall', { method: 'POST',
      headers: { ...viewer, origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Restricted reply', replyTo: through }) })).status, 403);
    const login = await fetch(origin + '/api/v1/login', { method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    const headers = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
    assert.deepEqual(await (await fetch(path + through, { headers })).json(), first);
    assert.equal((await fetch(path + foreign, { headers })).status, 422);
    for (const cursor of ['', 'bad', through + '&through=' + foreign, through + '&project=' + other]) {
      const response = await fetch(path + cursor, { headers });
      assert.ok([400, 422].includes(response.status));
    }

    const receipt = { id: randomUUID(), projectId: project, generation: 1 };
    const message = { text: 'Confirm once', replyTo: through, receipt };
    const send = (payload: unknown, target = project, auth = headers) =>
      fetch(origin + '/api/v1/projects/' + target + '/town-hall', { method: 'POST',
        headers: { ...auth, origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const deliveries = await Promise.all([send(message), send({ ...message, text: ' Confirm once ' }), send(message)]);
    for (const response of deliveries) {
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { id: receipt.id });
    }
    assert.equal((await send(message, project, viewer)).status, 403);
    assert.equal((await send(message, other)).status, 409);
    for (const attempt of [
      { ...message, text: 'Different' }, { ...message, replyTo: null },
      { ...message, receipt: { ...receipt, generation: 2 } },
      { ...message, receipt: { ...receipt, id: foreign } },
    ]) assert.equal((await send(attempt)).status, 409);
    assert.equal((await send({ ...message, receipt: { id: randomUUID() } })).status, 422);
    const meeting = randomUUID();
    await pool.query("INSERT INTO meetings VALUES ($1,$2,1,'{}')", [meeting, project]);
    await pool.query('INSERT INTO meeting_posts VALUES ($1,$2)', [first.posts[24].id, meeting]);
    assert.equal((await send({ text: 'Message 24', receipt: {
      ...receipt, id: first.posts[24].id, generation: 2 } })).status, 409);

    await pool.query('UPDATE projects SET generation=2 WHERE id=$1', [project]);
    assert.equal((await send(message)).status, 201);
    assert.equal((await send({ ...message, receipt: { ...receipt, id: randomUUID() } })).status, 409);
    assert.equal((await pool.query("SELECT id FROM events WHERE project_id=$1", [project])).rowCount, 1);
    assert.equal((await pool.query("SELECT id FROM town_hall_posts WHERE body='Confirm once'")).rowCount, 1);
    // An intentional repeat and a legacy client are both independent sends.
    assert.equal((await send({ ...message, receipt: { ...receipt, id: randomUUID(), generation: 2 } })).status, 201);
    assert.equal((await send({ text: message.text })).status, 201);
    assert.equal((await pool.query("SELECT id FROM town_hall_posts WHERE body='Confirm once'")).rowCount, 3);
  } finally {
    server.closeAllConnections();
    server.close();
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
