import { deepStrictEqual, equal } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { ProjectSummary } from '../src/shared/views.js';
import { attention } from '../src/web/rooms.js';

test('HQ routes open decisions, blockers and reviews to the relevant section without changing tab order', () => {
  const summary = (id: string, phase: ProjectSummary['phase'], day: number): ProjectSummary =>
    ({ id, name: id, repository: 'local', phase, updatedAt: new Date(2026, 0, day).toISOString() });
  const projects = [
    summary('a', 'review', 1), summary('b', 'delivered', 1), summary('c', 'owner_input', 3),
    summary('d', 'blocked', 2), summary('e', 'executing', 3), summary('f', 'owner_input', 2),
    summary('g', 'cancelled', 2), summary('h', 'planning', 1), summary('i', 'verifying', 1),
  ];
  deepStrictEqual(attention(projects).map(item => [item.project.id, item.section]),
    [['f', 'Town Hall'], ['c', 'Town Hall'], ['d', 'Overview'], ['a', 'Plan']]);
  equal(projects.map(project => project.id).join(''), 'abcdefghi');
});

test('production build includes standalone mobile launch metadata and matching icons', async () => {
  const manifest = JSON.parse(await readFile('dist/web/manifest.webmanifest', 'utf8'));
  equal(manifest.start_url, '/');
  equal(manifest.display, 'standalone');
  deepStrictEqual(manifest.icons.map((icon: { sizes: string }) => icon.sizes), ['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const png = await readFile('dist/web' + icon.src);
    equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), icon.sizes);
  }
  await readFile('dist/web/sw.js');
});

test('approval recap distinguishes task changes from changes to verification and roles', async () => {
  const { changes } = await import('../src/web/plan-comparison.js');
  const task = (id: string) => ({ id, title: id, role: 'writer', instructions: 'Create file', acceptance: ['Readable'], dependsOn: [] });
  const plan = { tasks: [task('same'), task('edit'), task('remove')], summary: 'Write docs', teams: [], roles: [], checks: [] };
  deepStrictEqual(changes(plan, { ...plan,
    roles: [{ id: 'writer', title: 'Writer', team: 'docs', agent: { runnerId: 'pc', adapter: 'reference' } }],
    checks: [{ executable: 'npm', args: ['test'] }],
    tasks: [task('add'), task('same'), { ...task('edit'), acceptance: ['Readable', 'Tested'] }],
  }).map(change => [change.key, change.action, change.title]), [
    ['Plan/checks', 'Edited', 'Verification commands'], ['Plan/order', 'Edited', 'Task order'],
    ['Role/writer', 'Added', 'Writer'],
    ['Task/add', 'Added', 'add'], ['Task/edit', 'Edited', 'edit'], ['Task/remove', 'Removed', 'remove'],
  ]);
});

test('a shared blocker gets one inbox entry, ranked by impact with a direct task route', () => {
  const blocked = (id: string, affected: number): ProjectSummary => ({
    id, name: id, phase: 'blocked', updatedAt: '2026-01-01', repository: 'local',
    blocker: { label: 'Build', affected, count: 2, taskKey: 'current/build' },
  });
  const entries = attention([blocked('small', 1), blocked('big', 4)]);
  deepStrictEqual(entries.map(entry => [entry.project.id, entry.section]), [['big', 'Tasks'], ['small', 'Tasks']]);
});

test('room order stays stable across activity, removes unavailable rooms and forgets their drafts', async () => {
  const { syncTabs } = await import('../src/web/tabs.js');
  const ids = (...keys: string[]) => keys.map(id => ({ id }));
  const tabs = syncTabs([], ids('a', 'b'));
  tabs[0] = { ...tabs[0], pinned: true, room: { ...tabs[0].room, draft: 'private' } };
  equal(syncTabs(tabs, ids('b', 'a')), tabs);
  const refreshed = syncTabs(tabs, ids('c', 'b', 'a'));
  deepStrictEqual(refreshed.map(item => item.id), ['a', 'b', 'c']);
  equal(refreshed[0].room.draft, 'private');
  const smaller = syncTabs(refreshed, ids('b', 'c'));
  const restored = syncTabs(smaller, ids('a', 'b', 'c'));
  deepStrictEqual(restored.map(item => item.id), ['b', 'c', 'a']);
  equal(restored[2].room.draft, '');
  equal(restored[2].pinned, false);
});

test('tab restoration is owner scoped and excludes credentials, decisions, staffing and message text', async () => {
  const { decodeSession, encodeSession, syncTabs } = await import('../src/web/tabs.js');
  const room = { section: 'Office' as const, desk: '$reviewer', filter: 'writer', traceKey: 'plan/edit',
    angle: 2, zoomed: true, draft: 'private', reply: 'private', staffing: { revisionId: 'private', people: [] },
    secret: 'private', approval: 'private' };
  const data = encodeSession({ owner: 'local', tabs: [{ id: 'a', pinned: true, room }] });
  equal(data.includes('private'), false);
  equal(decodeSession(data, 'owner').tabs.length, 0);
  const session = decodeSession(data, 'local');
  deepStrictEqual(session.tabs[0], { id: 'a', pinned: true, room: { section: 'Office', desk: '$reviewer',
    angle: 2, zoomed: true, filter: 'writer', traceKey: 'plan/edit', draft: '', reply: null } });
  equal(decodeSession('{bad json', 'local').tabs.length, 0);
  const broken = { id: 'a', pinned: 1, room: { section: 'Delete', angle: 100, draft: 'injected', desk: '../other' } };
  const saved = decodeSession(JSON.stringify({ owner: 'local', tabs: [null, broken, broken] }), 'local');
  const tabs = syncTabs(saved.tabs, [{ id: 'a' }]);
  equal(tabs.length, 1);
  equal(tabs[0].room.section, 'Town Hall');
  equal(tabs[0].room.angle, 1);
  equal(tabs[0].room.desk, undefined);
  equal(tabs[0].room.draft, '');
  equal(tabs[0].pinned, false);
});

test('task search includes only visible rooms and combines role, person, status and title', async () => {
  const { searchRooms } = await import('../src/web/search.js');
  const rooms = [{ id: 'one', name: 'Research' }, { id: 'two', name: 'Web' }];
  const card = {
    projectId: 'one', role: 'Data Engineer', employeeName: 'Zoë', employeeId: 'person', desk: 'build',
    key: 'plan/csv', title: 'Fix export', roleId: 'build', waiting: [], impact: 0, state: 'failed' as const,
    revision: 1, runnerId: 'pc', attempt: 1,
  };
  const cards = [card, { ...card, projectId: 'two', title: 'Export' },
    { ...card, projectId: 'gone', title: 'Secret export', impact: 12 }];
  equal(searchRooms(rooms, cards, '').total, 0);
  equal(searchRooms(rooms, cards, '  data ZOE\u0308 FAILED research ').total, 1);
  equal(searchRooms(rooms, cards, 'secret').total, 0);
  deepStrictEqual(searchRooms(rooms, cards, 'export').tasks.map(hit => hit.project), ['Web', 'Research']);
  equal(searchRooms(rooms.slice(1), cards, 'csv').total, 1);
  equal(searchRooms([], cards, 'export').total, 0);
  const many = Array.from({ length: 120 }, (_, impact) => ({ ...card, key: 'plan/t' + impact, impact }));
  const matches = searchRooms(rooms, many, 'fix');
  equal(matches.total, 120);
  equal(matches.tasks.length, 40);
  equal(matches.tasks[0].card.impact, 119);
});

test('company commands restrict exceptions to reviewed current runs and distinguish duplicate names', async () => {
  const { commandText, dispatchCommands } = await import('../src/web/search.js');
  const state = { version: 3, paused: false, active: 0, queued: 0, publishing: 0 };
  const room = (id: string, generation = 1) => ({ id, generation, name: 'Zoë Docs', jobs: [],
    threads: [{ id: 'thread', task: 'write', generation: 1, state: 'queued' as const }] });
  const plan = { ...state, preview: 'snapshot', selective: true, rooms: [room('alpha'), room('beta'), room('late', 2)] };
  equal(commandText('pause issue sync'), undefined);
  equal(commandText('  >  '), '');
  equal(commandText(' PAUSE   all EXCEPT  ZOE\u0308 '), 'pause all except zoë');
  const text = commandText('> pause all except docs')!;
  deepStrictEqual(dispatchCommands(text, state, plan).map(item => item.run), ['alpha/1', 'beta/1']);
  equal(dispatchCommands(text + ' bet', state, plan)[0].run, 'beta/1');
  deepStrictEqual(dispatchCommands(text + ' gone', state, plan), []);
  deepStrictEqual(dispatchCommands(text, state, { ...plan, selective: undefined }), []);
  deepStrictEqual(dispatchCommands(text, state, { ...plan, version: 2 }), []);
  deepStrictEqual(dispatchCommands(text, state), []);
  const held = { ...state, paused: true };
  deepStrictEqual(dispatchCommands('', held, plan).map(item => item.action), ['resume']);
  deepStrictEqual(dispatchCommands('', { ...held, keep: room('alpha') }, plan).map(item => item.action), ['pause', 'resume']);
  deepStrictEqual(dispatchCommands('pause company', state).map(item => item.action), ['pause']);
  deepStrictEqual(dispatchCommands('pause all except', state, { ...plan, rooms: [] }), []);
});

test('arranging a room swaps identities across zones without moving drafts, permissions or assignments', async () => {
  const { arrange, paletteIndex } = await import('../src/web/layout.js');
  const { decodeSession, encodeSession, syncTabs } = await import('../src/web/tabs.js');
  const projects = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }));
  const rows = syncTabs([], projects);
  rows[0] = { ...rows[0], pinned: true, finish: 'Clay', room: { ...rows[0].room, draft: 'private' } };
  rows[4] = { ...rows[4], room: { ...rows[4].room, desk: 'qa', draft: 'new decision' } };
  const moved = arrange(rows, 'e', 'a', 'Iris');
  deepStrictEqual(moved.map(room => room.id), ['e','b','c','d','a']);
  equal(moved[0].room, rows[4].room);
  equal(moved[4], rows[0]);
  equal(moved[4].pinned, true);
  equal(moved[4].finish, 'Clay');
  equal(paletteIndex(moved[0].finish, 0), 3);
  equal(paletteIndex(undefined, 5), 1);
  equal(arrange(moved, 'missing', 'e', 'Lake'), moved);
  equal(arrange(moved, 'e', 'missing', 'Lake'), moved);
  equal(syncTabs(moved, projects), moved);
  const raw = encodeSession({ owner: 'alice', tabs: moved });
  equal(raw.includes('private') || raw.includes('new decision'), false);
  equal(decodeSession(raw, 'bob').tabs.length, 0);
  const restored = decodeSession(raw, 'alice').tabs;
  equal(restored[0].finish, 'Iris');
  equal(restored[0].room.desk, 'qa');
  equal(decodeSession(raw.replace('Iris', 'url(other)'), 'alice').tabs[0].finish, undefined);
  equal(arrange(restored, 'e', 'e')[0].finish, undefined);
  const fewer = syncTabs(restored, projects.slice(0, 4));
  equal(syncTabs(fewer, projects)[4].finish, undefined);
});

test('Town Hall cursors follow committed order and report a window gap without guessing totals', async () => {
  const { unreadPosts } = await import('../src/web/reading.js');
  const posts = [{ id: 'z' }, { id: 'a' }, { id: 'm' }];
  equal(unreadPosts(posts), undefined);
  equal(unreadPosts([], 'z'), undefined);
  equal(unreadPosts(posts, 'm'), undefined);
  deepStrictEqual(unreadPosts(posts, null), { first: 'z', count: 3, gap: false });
  deepStrictEqual(unreadPosts(posts, 'z'), { first: 'a', count: 2, gap: false });
  deepStrictEqual(unreadPosts(posts, 'lost'), { first: 'z', count: 3, gap: true });
  const full = Array.from({ length: 150 }, (_, index) => ({ id: String(index) }));
  deepStrictEqual(unreadPosts(full, null), { first: '0', count: 150, gap: true });
  deepStrictEqual(unreadPosts(full, '148'), { first: '149', count: 1, gap: false });
});

test('Town Hall stores only a validated per-room read cursor for the active owner', async () => {
  const { decodeSession, encodeSession, syncTabs } = await import('../src/web/tabs.js');
  const readThrough = 'a9758489-0ab9-4c10-a846-b6a969317a8a';
  const tabs = syncTabs([], [{ id: 'first' }, { id: 'second' }]);
  tabs[0].room = { ...tabs[0].room, readThrough, readingAt: 'private', draft: 'private', reply: 'private',
    receipt: { id: 'private', projectId: 'first', generation: 1 } };
  tabs[1].room = { ...tabs[1].room, readThrough: null };
  const data = encodeSession({ owner: 'owner', tabs });
  equal(data.includes('private'), false);
  equal(decodeSession(data, 'other').tabs.length, 0);
  const restored = decodeSession(data, 'owner').tabs;
  equal(restored[0].room.readThrough, readThrough);
  equal(restored[1].room.readThrough, null);
  equal(syncTabs(restored, [{ id: 'second' }]).some(tab => tab.room.readThrough === readThrough), false);
  equal(decodeSession(data.replace(readThrough, 'private'), 'owner').tabs[0].room.readThrough, undefined);
  tabs[0].room.readThrough = 'private';
  equal(encodeSession({ owner: 'owner', tabs }).includes('private'), false);
});
