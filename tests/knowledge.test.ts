import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/server/app.js';
import { migrate, transaction } from '../src/server/db.js';
import { changePage, searchPages, wikiChange, wikiSearch } from '../src/server/knowledge.js';
import { changeBook, searchBook } from '../src/server/runbooks.js';
import { copyPackage, verifyBackup } from '../src/server/recovery.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { agentModes } from '../src/shared/protocol.js';

const fields = { title: 'Café reports', body: 'Private kiwi test', source: 'Issue 139',
  expiresAt: new Date(Date.now() + 86400000).toISOString() };
const create = { action: 'create', generation: 1, ...fields };
const all = { includeUnverified: true };

test('portable wiki reopens with its index and excludes unverified or stale pages from retrieval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-wiki-'));
  let store = await LocalStore.open(root);
  try {
    const registration = { name: 'Local', slots: 1, publisher: true, adapters: [{ name: 'reference', modes: [...agentModes] }] };
    await store.setLocalRunner(registration);
    const setup = {
      name: 'Reports', repository: 'local', objective: 'Check results', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'reference' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    };
    const project = await store.createProject(setup);
    const other = await store.createProject({ ...setup, name: 'Separate' });
    const change = (input: object, room = project) => store.transaction({ project: room },
      db => changePage(db, room, 'Owner', wikiChange.parse(input)));
    const search = (input: object = {}, room = project) => store.transaction({ project: room },
      db => searchPages(db, room, wikiSearch.parse(input)));
    const book = await store.transaction('catalog', db => changeBook(db, 'company', 'Owner', wikiChange.parse(create)));
    await store.transaction('catalog', db => changeBook(db, 'company', 'Owner',
      { action: 'verify', id: book.id, revision: 1, generation: 1 }));
    const company = (workspace: LocalStore) => workspace.transaction('catalog', db =>
      searchBook(db, 'company', wikiSearch.parse({ query: 'kiwi' })));
    assert.equal((await company(store)).pages[0].id, book.id);
    assert.deepEqual((await search(all)).pages, []);
    const { id } = await change(create);
    const target = { id, generation: 1, revision: 1 };
    assert.equal((await search()).pages.length, 0);
    assert.equal((await search(all)).pages[0].status, 'proposal');
    assert.equal((await search(all, other)).pages.length, 0);
    await assert.rejects(change({ action: 'verify', ...target }, other), /changed/);
    await change({ action: 'verify', ...target });
    const view = await store.detail(project);
    assert.ok(!JSON.stringify(view).includes(fields.body));
    for (const file of ['START_HERE.md', 'project.json', 'history.jsonl', 'town-hall.jsonl']) {
      assert.ok(!(await readFile(join(view.project.packagePath!, file), 'utf8')).includes(fields.body));
    }
    await store.stop();
    const backup = join(root, 'wiki backup');
    const saved = await copyPackage('backup', view.project.packagePath!, backup);
    assert.equal((await verifyBackup(backup)).digest, saved.digest);
    const restored = await copyPackage('restore', backup, join(root, 'restored'));
    const separate = await LocalStore.open(join(root, 'other installation'));
    try {
      assert.equal(await separate.openProject(restored.path), project);
      assert.deepEqual((await company(separate)).pages, []);
      assert.equal(await separate.transaction({ project, readOnly: true }, async db =>
        (await db.query("SELECT name FROM sqlite_master WHERE name LIKE 'runbook_%'")).rowCount), 0);
      const { pages } = await separate.transaction({ project }, db =>
        searchPages(db, project, wikiSearch.parse({ query: 'kiwi' })));
      assert.equal(pages.length, 1);
      assert.equal(pages[0].id, id);
      assert.equal(pages[0].status, 'verified');
      assert.equal((await separate.summaries()).length, 1);
      await separate.transaction({ project }, db =>
        changePage(db, project, 'Owner', { action: 'delete', generation: 1, id, revision: 2 }));
    } finally { await separate.stop(); }
    store = await LocalStore.open(root);
    assert.equal((await company(store)).pages[0].id, book.id);
    const token = await store.setLocalRunner(registration);
    assert.ok(!JSON.stringify(await store.claim(token)).includes(fields.body));
    const [page] = (await search({ query: 'CAFE\u0301 Kiwi 139 kiwi' })).pages;
    assert.equal(page.id, id);
    assert.equal(page.reviewedBy, 'Owner');
    assert.equal(page.revision, 2);
    assert.equal((await search({ query: 'kiwi missing' })).pages.length, 0);
    await assert.rejects(search({ query: '***' }), /12 words/);
    await assert.rejects(change({ ...create, expiresAt: new Date(0).toISOString() }), /future/);
    await store.transaction({ project }, db => db.query('UPDATE projects SET generation=2 WHERE id=$1', [project]));
    assert.equal((await search()).pages.length, 0);
    assert.equal((await search(all)).pages[0].status, 'outdated');
    await assert.rejects(change({ ...create }), /run changed/);
    await change({ action: 'edit', ...fields, id, revision: 2, generation: 2, body: 'Replacement content' });
    assert.equal((await search({ ...all, query: 'kiwi' })).pages.length, 0);
    const [edited] = (await search({ ...all, query: 'replacement' })).pages;
    assert.equal(edited.reviewedAt, null);
    assert.equal(edited.reviewedBy, null);
    assert.equal(edited.status, 'proposal');
    await store.transaction({ project }, db => db.query('UPDATE wiki_pages SET expires_at=$1 WHERE id=$2',
      [new Date(0).toISOString(), id]));
    assert.equal((await search(all)).pages[0].status, 'expired');
    await assert.rejects(change({ action: 'verify', id, generation: 2, revision: 3 }), /changed/);
    await change({ action: 'delete', id, generation: 2, revision: 3 });
    assert.equal((await search(all)).pages.length, 0);
    assert.equal((await store.transaction({ project }, db => db.query('SELECT * FROM wiki_terms'))).rows.length, 0);
  } finally {
    await store.stop();
    await rm(root, { recursive: true, force: true });
  }
});

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
test('wiki search and review require the owner and bind the project, run and revision on PostgreSQL', {
  skip: !connectionString,
}, async () => {
  const schema = 'wiki_' + randomUUID().replaceAll('-', '');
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
    const send = async (path: string, data: object, status = 200, headers: Record<string, string> = {}) => {
      const res = await fetch(endpoint + path, { method: 'POST', body: JSON.stringify(data),
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers } });
      const result = await res.json();
      assert.equal(res.status, status, JSON.stringify(result));
      if (path === 'login') cookie = res.headers.get('set-cookie')!.split(';')[0];
      return result;
    };
    const path = 'projects/' + project + '/wiki', otherPath = 'projects/' + other + '/wiki';
    const company = 'runbooks/company';
    await send(company + '/search', all, 401);
    await send(company, create, 401);
    await send(path + '/search', all, 401);
    await send(path, create, 401);
    await send('login', { password: 'fixture' });
    const phone = { Origin: 'capacitor://localhost', Cookie: '' };
    const { code } = await send('phones/code', {}, 201);
    const { credential } = await send('phone/connect', { code, name: 'Test phone' }, 201, phone);
    await send('phone/' + path + '/search', all, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send('phone/' + company + '/search', all, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send('phone/' + company, create, 403, { ...phone, Authorization: 'Bearer ' + credential });
    await send('runbooks/employee-' + randomUUID(), create, 404);
    await send('runbooks/' + project, create, 422);
    const book = await send(company, create);
    const target = { action: 'verify', id: book.id, generation: 1, revision: 1 };
    await send(path, target, 409);
    await send(company, target);
    await migrate(db);
    const [guide] = (await send(company + '/search', { query: 'KIWI' })).pages;
    assert.equal(guide.runbook, 'company');
    assert.equal(guide.projectId, undefined);
    assert.equal(guide.owner, 'Workspace owner');
    assert.deepEqual((await send(path + '/search', all)).pages, []);
    await send(company, { ...target, action: 'delete', revision: 2 });
    assert.equal((await db.query('SELECT * FROM runbook_terms')).rowCount, 0);
    await send(path, { ...create, reviewedBy: 'spoofed' }, 422);
    await send(path, { ...create, projectId: other }, 422);
    const { id } = await send(path, create);
    await migrate(db);
    const verify = { action: 'verify', id, generation: 1, revision: 1 };
    await send(otherPath, verify, 409);
    assert.deepEqual((await send(otherPath + '/search', all)).pages, []);
    await send(path, verify);
    const [page] = (await send(path + '/search', { query: 'test café' })).pages;
    assert.equal(page.owner, 'Workspace owner');
    assert.equal(page.status, 'verified');
    assert.equal(page.projectId, project);
    assert.equal(page.reviewedBy, page.owner);
    await db.query('UPDATE wiki_pages SET expires_at=$1 WHERE id=$2', [new Date(0).toISOString(), id]);
    assert.deepEqual((await send(path + '/search', { query: 'kiwi' })).pages, []);
    assert.equal((await send(path + '/search', all)).pages[0].status, 'expired');
    const edit = { ...create, id, revision: 2, action: 'edit' };
    const outcomes = await Promise.allSettled(['Red', 'Blue'].map(title => transaction(db, client =>
      changePage(client, project, 'Workspace owner', wikiChange.parse({ ...edit, title })))));
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    assert.match(outcomes.find(outcome => outcome.status === 'rejected')?.reason.message, /changed/);
    await send(path, { ...verify, action: 'delete', revision: 2 }, 409);
    assert.deepEqual((await send(path + '/search', {})).pages, []);
    await send(path, { ...verify, action: 'delete', revision: 3 });
    assert.equal((await db.query('SELECT * FROM wiki_terms')).rowCount, 0);
    for (let i = 0; i < 21; i++) await send(path, { ...create, title: 'Test ' + i });
    const batch = await send(path + '/search', all);
    const next = await send(path + '/search', { ...all, offset: 20 });
    assert.equal(batch.more, true);
    assert.equal(next.more, false);
    assert.equal(new Set([...batch.pages, ...next.pages].map(page => page.id)).size, 21);
    assert.deepEqual((await send(otherPath + '/search', all)).pages, []);
  } finally {
    server.close();
    await db.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
