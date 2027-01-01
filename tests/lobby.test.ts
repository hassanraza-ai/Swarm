import { deepStrictEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { CardSummary } from '../src/shared/cards.js';
import type { ProjectSummary } from '../src/shared/views.js';
import { floorRooms } from '../src/web/lobby.js';

const now = Date.UTC(2026, 4, 1);
const lastSeen = new Date(now).toISOString();
const computer = { id: 'pc', lastSeen, revoked: false };
const project: ProjectSummary = {
  id: 'docs', name: 'Design', repository: 'local', phase: 'executing', updatedAt: lastSeen,
};
const card: CardSummary = {
  projectId: 'docs', role: 'Reviewer', employeeName: 'Zoe', employeeId: 'person', desk: '$reviewer',
  key: 'plan/csv', title: 'Check export', roleId: 'build', waiting: [], impact: 0, state: 'running',
  revision: 1, runnerId: 'pc', attempt: 1,
};

test('HQ preserves tab order and separates rooms with identical titles across independent board refreshes', () => {
  const rooms = floorRooms(['docs', 'removed', 'web'], [{ ...project, id: 'web' }, project],
    [{ ...card, projectId: 'removed' }, card], [computer], false, now);
  deepStrictEqual(rooms.map(room => room.project.id), ['docs', 'web']);
  deepStrictEqual(rooms[0].staffed, [card]);
  deepStrictEqual(rooms[1].tasks, []);
  const [missing] = floorRooms(['docs'], [project], undefined, [computer], false, now);
  deepStrictEqual(missing.tasks, []);
  deepStrictEqual(missing.staffed, []);
});

test('HQ shows confirmed activity only for current, unrevoked runners and active rooms', () => {
  for (const contact of [[], [{ ...computer, revoked: true }], [{ ...computer, lastSeen: 'invalid' }],
    [{ ...computer, lastSeen: new Date(now - 60000).toISOString() }]]) {
    const [room] = floorRooms(['docs'], [project], [card], contact, false, now);
    equal(room.staffed.length, 0);
    equal(room.silent, 1);
  }
  for (const phase of ['review', 'delivered', 'cancelled', 'owner_input'] as const) {
    equal(floorRooms(['docs'], [{ ...project, phase }], [card], [computer], false, now)[0].staffed.length, 0);
  }
  const [held] = floorRooms(['docs'], [project], [card],
    [{ ...computer, control: { paused: true, version: 1 } }], false, now);
  equal(held.staffed.length, 0);
  equal(held.silent, 0);
  const [paused] = floorRooms(['docs'], [project], [card], [computer], true, now);
  equal(paused.staffed.length, 0);
  equal(paused.silent, 0);
});

test('HQ prioritizes blockers by impact ahead of active reviews and finished tasks without sorting the board', () => {
  const cards: CardSummary[] = [
    { ...card, key: 'rev/end', state: 'done' }, card, { ...card, key: 'rev/a', state: 'failed' },
    { ...card, key: 'rev/b', state: 'failed', impact: 4 }, { ...card, key: 'rev/c', state: 'held' },
  ];
  const [room] = floorRooms(['docs'], [{ ...project, phase: 'blocked' }], cards, [computer], false, now);
  equal(room.done, 1);
  deepStrictEqual(room.staffed, [card]);
  deepStrictEqual(room.tasks.map(c => c.key), ['rev/b', 'rev/a', 'plan/csv', 'rev/c', 'rev/end']);
  equal(cards[0].key, 'rev/end');
});

test('the floor shows active desks only for the run exempted from a company pause', () => {
  const keep = { id: project.id, name: project.name, generation: 3 };
  const projects = [{ ...project, generation: 3 }, { ...project, id: 'other', generation: 3 }];
  const cards = [card, { ...card, projectId: 'other' }];
  const visible = () => floorRooms(['docs', 'other'], projects, cards, [computer], true, now, keep);
  deepStrictEqual(visible().map(room => room.staffed.length), [1, 0]);
  projects[0].generation++;
  deepStrictEqual(visible().map(room => room.staffed.length), [0, 0]);
});

test('independent room and board polls never attribute another run to this floor, booking or search result', async () => {
  const { currentCards } = await import('../src/web/company.js');
  const { searchRooms } = await import('../src/web/search.js');
  const projects = [{ ...project, generation: 2 }, { ...project, id: 'web', generation: 1 }];
  const unchanged = { ...card, projectId: 'web', generation: 1, employeeId: 'other', title: 'Publish help' };
  for (const generation of [1, 3]) {
    const board = [{ ...card, generation }, unchanged, { ...card, projectId: 'gone' }];
    const { cards, syncing } = currentCards(projects, board);
    deepStrictEqual(cards, [unchanged]);
    deepStrictEqual([...syncing], ['docs']);
    const rooms = floorRooms(['docs', 'web'], projects, cards, [computer], false, now);
    deepStrictEqual(rooms.map(r => r.staffed.length), [0, 1]);
    equal(searchRooms(projects, cards!, 'export').total, 0);
    equal(searchRooms(projects, cards!, 'publish').total, 1);
    const aligned = currentCards(projects, [{ ...card, generation: 2 }, unchanged]);
    equal(aligned.syncing.size, 0);
    equal(searchRooms(projects, aligned.cards!, 'export').total, 1);
    equal(board.length, 3);
  }
  equal(currentCards(projects).cards, undefined);
  deepStrictEqual(currentCards(projects, [card]).cards, [card]);
});
