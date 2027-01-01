import { test } from 'node:test';
import { equal, deepStrictEqual } from 'node:assert/strict';
import { desksFor } from '../src/web/desks.js';
import type { JobView, ProjectView, RunnerView } from '../src/shared/views.js';

const agent = { runnerId: 'machine', adapter: 'reference' };
const runner: RunnerView = {
  id: 'machine', name: 'PC', adapters: [], slots: 1, publisher: true, revoked: false,
  lastSeen: new Date(0).toISOString(),
};
const job: JobView = {
  generation: 2, taskId: 'write', id: 'job', label: 'Writing', mode: 'implement', status: 'running',
  attempt: 1, ...agent, error: null, result: null,
};
function fixture(): ProjectView {
  return {
    project: {
      id: 'project', name: 'Project', phase: 'executing', repository: 'local', updatedAt: '', base: null,
      generation: 2, question: null, questionJob: null, decisions: [], delivery: null,
      setup: { name: 'Project', repository: 'local', branch: 'main', objective: 'Write', constraints: '',
        runnerIds: ['machine'], lead: agent, publisherId: 'machine' },
    },
    jobs: [{ ...job, generation: 1, status: 'failed' }, job],
    events: [], discussion: [],
    revisions: [{ id: 'plan', generation: 2, number: 1, approved: true, createdAt: '', plan: {
      summary: '', teams: [], checks: [],
      roles: ['writer', 'editor'].map(id => ({ id, title: id, agent, team: 'team' })),
      tasks: [
        { id: 'write', title: 'Write', role: 'writer', instructions: '', dependsOn: [], acceptance: [] },
        { id: 'edit', title: 'Edit', role: 'editor', instructions: '', dependsOn: ['write'], acceptance: [] },
      ],
    } }],
  };
}

test('desks reflect only current jobs and the responsible role even on a shared PC', () => {
  const view = fixture();
  const desks = desksFor(view, [runner], 1);
  deepStrictEqual(desks.map(item => item.state), ['Idle', 'Working', 'Waiting']);
  deepStrictEqual(desks[2].cards[0].waiting, ['write']);
  view.jobs[1] = { ...job, status: 'done' };
  equal(desksFor(view, [runner], 1)[2].cards[0].state, 'ready');
});

test('a revoked or silent runner never animates as working, and an owner question is still visible', () => {
  const view = fixture();
  view.project.phase = 'owner_input';
  deepStrictEqual(desksFor(view, [runner], 60_000).map(item => item.state), ['Needs answer', 'Offline', 'Offline']);
  equal(desksFor(view, [{ ...runner, revoked: true }], 1)[1].state, 'Offline');
});

test('team, desk and company summaries agree about pending publication and staff pauses', async () => {
  const { roomCards, summarizeCard } = await import('../src/shared/cards.js');
  const view = fixture();
  view.jobs[1] = { ...job, status: 'done' };
  view.threads = [{ id: 'thread', taskId: 'write', repository: 'test/private', issue: 7, state: 'uncertain' }];
  view.assignments = [{ id: 'atlas', name: 'Atlas', title: 'Writer', roleId: 'editor' }];
  const cards = roomCards(view).map(summarizeCard);
  deepStrictEqual(cards.map(item => item.state), ['publishing', 'waiting']);
  equal(cards[0].impact, 1);
  equal(cards[1].key, 'plan/edit');
  equal(desksFor(view, [runner], 1)[2].state, 'Waiting');
  view.threads[0].state = 'confirmed';
  const staff = [{ id: 'atlas', name: 'Atlas', title: 'Writer', managerId: null, paused: true }];
  equal(desksFor(view, [runner], 1, staff)[2].state, 'Paused');
  equal(roomCards(view, staff)[1].state, 'paused');
  view.project.phase = 'blocked';
  equal(roomCards(view)[1].state, 'ready');
  view.jobs[1] = { ...job, status: 'failed' };
  equal(roomCards(view)[1].state, 'held');
  view.project.generation++;
  equal(roomCards(view).length, 0);
});

test('a manager queue includes nested reports and excludes unrelated employees', async () => {
  const { reportsTo } = await import('../src/web/company.js');
  const staff = ['director', 'lead', 'writer', 'other'].map((id, i) => ({
    id, name: id, title: id, managerId: [null, 'director', 'lead', null][i], paused: false,
  }));
  deepStrictEqual([...reportsTo(staff, 'director')], ['director', 'lead', 'writer']);
  deepStrictEqual([...reportsTo(staff, 'writer')], ['writer']);
});

test('the same card moves to a reviewer desk and returns to its developer after acceptance', () => {
  const view = fixture();
  view.reviewer = { id: 'mira', name: 'Mira', title: 'QA', ...agent };
  view.jobs[1] = { ...job, status: 'done' };
  view.jobs.push({ ...job, id: 'review', mode: 'review' });
  const desks = desksFor(view, [runner], 1);
  equal(desks[1].cards.length, 0);
  equal(desks[3].state, 'Working');
  equal(desks[3].cards[0].key, 'plan/write');
  equal(desks[3].cards[0].employeeId, 'mira');
  equal(desks[2].cards[0].state, 'waiting');
  view.jobs[2].status = 'done';
  const accepted = desksFor(view, [runner], 1);
  equal(accepted[3].state, 'Idle');
  equal(accepted[1].cards[0].key, 'plan/write');
  equal(accepted[1].cards[0].state, 'done');
  equal(accepted[2].cards[0].state, 'ready');
});

test('a shared desk shows the other room without replacing its own queue or animating a duplicate worker', async () => {
  const { roomCards, summarizeCard } = await import('../src/shared/cards.js');
  const view = fixture();
  view.assignments = [{ id: 'atlas', name: 'Atlas', title: 'Writer', roleId: 'writer' }];
  const own = summarizeCard(roomCards(view)[0]);
  const other = { ...own, runnerId: 'remote', projectId: 'website', key: 'revision/csv', title: 'Add export' };
  const remote = { ...runner, id: 'remote', lastSeen: new Date(1000).toISOString() };
  const desk = (cards: typeof own[], pc = remote) => desksFor(view, [runner, pc], 1000, [], cards)[1];
  equal(desk([own]).state, 'Working');
  equal(desk([other]).state, 'Checking assignment');
  view.jobs[1] = { ...job, status: 'queued' };
  equal(desk([other]).state, 'Booked elsewhere');
  equal(desk([other]).booking?.key, 'revision/csv');
  equal(desk([other]).cards[0].key, own.key);
  equal(desk([other], { ...remote, revoked: true }).state, 'Lost contact');
  equal(desksFor(view, [runner, remote], 61000, [], [other])[1].state, 'Lost contact');
  equal(desk([{ ...other, employeeId: 'other' }]).state, 'Queued');
  equal(desk([{ ...other, state: 'done' }]).state, 'Queued');
  equal(desk([]).booking, undefined);
  view.reviewer = { id: 'mira', name: 'Mira', title: 'QA', ...agent };
  const review = { ...other, employeeId: 'mira', desk: '$reviewer' };
  const desks = desksFor(view, [runner, remote], 1000, [], [review]);
  equal(desks[3].state, 'Booked elsewhere');
  equal(desks[3].booking?.desk, '$reviewer');
  equal(desks[1].state, 'Queued');
});

test('stale room data freezes active desks and hides cross-room navigation until refreshed', async () => {
  const { roomCards, summarizeCard } = await import('../src/shared/cards.js');
  const view = fixture();
  view.assignments = [{ id: 'atlas', name: 'Atlas', title: 'Writer', roleId: 'editor' }];
  const other = { ...summarizeCard(roomCards(view)[0]), projectId: 'other', employeeId: 'atlas' };
  const desks = desksFor(view, [runner], 1, [], [other], true);
  equal(desks[1].state, 'Status unknown');
  equal(desks[2].booking, undefined);
  equal(desks[1].cards[0].key, 'plan/write');
  const restored = desksFor(view, [runner], 1, [], [other]);
  equal(restored[1].state, 'Working');
  equal(restored[2].state, 'Booked elsewhere');
});
