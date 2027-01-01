import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { migrate } from '../src/server/db.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { changeDeliverable, deliverableChange, readDeliverables } from '../src/server/deliverables.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { copyPackage } from '../src/server/recovery.js';
import { agentModes } from '../src/shared/protocol.js';

const draft = { action: 'save', generation: 1, id: randomUUID(), previous: null,
  title: 'Quiet study', format: 'report', content: 'Draft note · 東京\nA second line.\n', criteria: 'Two lines' };
const accept = { action: 'accept', generation: 1, id: draft.id, revision: 1, evidence: 'Read both lines' };

test('project records keep accepted bytes and evidence across versions, migration and closed-package restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-records-'));
  let store = await LocalStore.open(root);
  try {
    await store.setLocalRunner({ name: 'Computer', slots: 1, timed: true, publisher: true,
      adapters: [{ name: 'reference', modes: [...agentModes] }] });
    const setup = {
      name: 'Studio', limits: { attempts: 3, minutes: 5 }, objective: 'Check a design', constraints: '', repository: 'local', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    };
    const project = await store.createProject(setup);
    const other = await store.createProject({ ...setup, name: 'Separate project' });
    const change = (input: object, room = project) => store.transaction({ project: room }, db =>
      changeDeliverable(db, room, 'Owner', deliverableChange.parse(input)));
    const read = (room = project, offset = 0) => store.transaction({ project: room, readOnly: true }, db =>
      readDeliverables(db, room, offset));
    await assert.rejects(change({ ...draft, content: '\ud800' }));
    await assert.rejects(change({ ...draft, author: 'Untrusted' }));
    await assert.rejects(change({ ...accept, evidence: '  ' }));
    await assert.rejects(change({ ...draft, format: 'dataset', content: '[null]' }), /JSON array/);
    await change(draft);
    await assert.rejects(change(draft), /unavailable/);
    await assert.rejects(change(accept, other), /unavailable/);
    assert.deepEqual((await read(other)).items, []);
    await change(accept);
    await assert.rejects(change({ ...accept, evidence: 'Changed' }), /unavailable/);
    await change({ ...draft, format: 'dataset', previous: 1, content: '[{"id":1}]' });
    await assert.rejects(change(accept), /unavailable/);
    const page = await read();
    assert.equal(page.items[0].projectId, project);
    assert.equal(page.items[0].acceptance, undefined);
    assert.equal(page.items[0].format, 'dataset');
    assert.equal(page.items[1].acceptance?.evidence, accept.evidence);
    assert.equal(page.items[1].latest, 2);
    assert.equal(page.items[1].content, draft.content);
    assert.equal(page.items[1].digest, createHash('sha256').update(draft.content).digest('hex'));
    const view = await store.detail(project);
    assert.equal(view.project.delivery, null);
    assert.equal(view.project.budget?.used, 0);
    assert.ok(view.events.some(event => event.message.includes('accepted deliverable')));
    assert.ok(!JSON.stringify(view).includes('Draft note'));
    for (const file of ['START_HERE.md', 'project.json', 'history.jsonl', 'town-hall.jsonl']) {
      assert.ok(!(await readFile(join(view.project.packagePath!, file), 'utf8')).includes('Draft note'));
    }
    await store.stop();
    const backup = join(root, 'outputs backup');
    await copyPackage('backup', view.project.packagePath!, backup);
    const restored = await copyPackage('restore', backup, join(root, 'restored'));
    store = await LocalStore.open(join(root, 'other computer'));
    assert.equal(await store.openProject(restored.path), project);
    assert.deepEqual(await read(), page);
    await store.transaction({ project }, db => db.query('UPDATE projects SET generation=2 WHERE id=$1', [project]));
    await assert.rejects(change({ ...accept, revision: 2 }), /run changed/);
    await assert.rejects(change({ ...accept, generation: 2, revision: 2 }), /unavailable/);
    for (let previous = 2; previous < 10; previous++) {
      await change({ ...draft, format: 'design', generation: 2, previous, content: 'Design ' + (previous + 1) });
    }
    assert.equal((await read()).more, true);
    assert.deepEqual((await read(project, 8)).items.map(item => item.revision), [2, 1]);
    assert.ok((await read()).items.every(item => item.latest === 10 && !item.acceptance));
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('shared deliverables require owner access, exact project sources and a single winning acceptance', {
  skip: !connectionString,
}, async () => {
  const schema = 'outputs_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const db = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const origin = 'https://swarm.test';
  const server = createApp(db, { origin, ownerPassword: 'fixture' }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/v1/';
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(db);
    const project = randomUUID(), other = randomUUID();
    for (const room of [project, other]) {
      await db.query("INSERT INTO projects(id,setup,phase) VALUES($1,'{}','planning')", [room]);
    }
    let cookie = '';
    const send = async (path: string, data?: object, status = 200, headers: Record<string, string> = {}) => {
      const res = await fetch(endpoint + path, { method: data ? 'POST' : 'GET', body: JSON.stringify(data),
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers } });
      const result = await res.json();
      assert.equal(res.status, status, JSON.stringify(result));
      if (path === 'login') cookie = res.headers.get('set-cookie')!.split(';')[0];
      return result;
    };
    const path = 'projects/' + project + '/deliverables', otherPath = 'projects/' + other + '/deliverables';
    await send(path, undefined, 401);
    await send(path, draft, 401);
    await send('login', { password: 'fixture' });
    const { code } = await send('phones/code', {}, 201);
    const phone = { Origin: 'capacitor://localhost', Cookie: '' };
    const { credential } = await send('phone/connect', { code, name: 'Test phone' }, 201, phone);
    const paired = { ...phone, Authorization: 'Bearer ' + credential };
    await send('phone/' + path, undefined, 403, paired);
    await send('phone/' + path, draft, 403, paired);
    const timer = 'projects/' + project + '/routine';
    await send(timer, undefined, 401, { Cookie: '' });
    await send('phone/' + timer, undefined, 403, paired);
    await send('phone/' + timer, { action: 'stop' }, 403, paired);
    await send(path + '?offset=-1', undefined, 422);
    const source = randomUUID();
    await db.query(`INSERT INTO town_hall_posts(id,project_id,generation,kind,author,role,body)
      VALUES($1,$2,1,'agent','Ava','Designer',$3)`, [source, project, draft.content]);
    await send(otherPath, { ...draft, source }, 422);
    await send(path, { ...draft, source, content: 'Different message' }, 422);
    await send(path, { ...draft, source, author: 'Ava' }, 422);
    await send(path, { ...draft, source });
    await migrate(db);
    const [item] = (await send(path)).items;
    assert.deepEqual(item.source, { post: source, author: 'Ava', role: 'Designer' });
    assert.equal(item.author, 'Workspace owner');
    assert.equal(item.content, draft.content);
    assert.deepEqual((await send(otherPath)).items, []);
    const attempts = await Promise.all(['Manual check', 'Independent check'].map(evidence =>
      fetch(endpoint + path, { method: 'POST', body: JSON.stringify({ ...accept, evidence }),
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' } })));
    assert.deepEqual(attempts.map(result => result.status).sort(), [200,409]);
    assert.equal((await send(path)).items[0].acceptance.by, 'Workspace owner');
    await db.query('UPDATE projects SET generation=2 WHERE id=$1', [project]);
    await send(path, { ...draft, previous: 1, generation: 2, source }, 422);
    await send(path, { ...draft, previous: 1, generation: 2 });
    const history = (await send(path)).items;
    assert.equal(history[0].acceptance, undefined);
    assert.equal(history[0].source, undefined);
    assert.equal(history[1].revision, 1);
    assert.equal(history[1].latest, 2);
    assert.equal(history[1].source.author, 'Ava');
    assert.equal((await db.query('SELECT * FROM events WHERE project_id=$1', [project])).rowCount, 3);
    assert.equal((await db.query('SELECT * FROM jobs')).rowCount, 0);
  } finally {
    server.close();
    await db.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
