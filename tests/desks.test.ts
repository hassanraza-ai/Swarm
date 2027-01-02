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
  equal(desks[3].state, 'Reviewing');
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
  const { currentCards } = await import('../src/web/company.js');
  const bookings = (generation: number) => currentCards([{ id: other.projectId, generation }], [{ ...other, generation: 1 }]);
  equal(desk(bookings(2).cards!).booking, undefined);
  equal(desk(bookings(1).cards!).state, 'Booked elsewhere');
  equal(desk([other]).contact?.id, remote.id);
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

test('dependency paths collapse shared causes and skip completed, unrelated and old-revision tasks', async () => {
  const { dependencies } = await import('../src/web/dependencies.js');
  const view = fixture();
  view.project.phase = 'blocked';
  const tasks = view.revisions[0].plan.tasks;
  tasks.push({ ...tasks[1], id: 'proof' }, { ...tasks[0], id: 'other' }, { ...tasks[0], id: 'receipt' },
    { ...tasks[1], id: 'publish', dependsOn: ['proof', 'edit', 'receipt'] });
  view.jobs[1] = { ...job, status: 'failed' };
  view.jobs.push({ ...job, taskId: 'receipt', id: 'post', status: 'done' });
  view.threads = [{ id: 'pending', taskId: 'receipt', repository: 'test/private', issue: 8, state: 'uncertain' }];
  const trace = (key: string) => dependencies(desksFor(view, [runner], 1).flatMap(desk => desk.cards), key);
  const paths = () => trace('plan/publish')?.causes.map(path => path.map(card => card.task.id));
  equal(trace('older/publish'), undefined);
  const root = trace('plan/write')!;
  equal(root.center.impact, 3);
  deepStrictEqual(root.after.map(card => card.task.id), ['edit', 'proof']);
  const target = trace('plan/publish')!;
  equal(target.center.state, 'held');
  deepStrictEqual(target.before.map(card => card.state), ['publishing', 'held', 'held']);
  deepStrictEqual(paths(), [['receipt', 'publish'], ['write', 'proof', 'publish']]);
  view.threads[0].state = 'confirmed';
  deepStrictEqual(paths(), [['write', 'proof', 'publish']]);
  view.jobs[1].status = 'done';
  deepStrictEqual(paths(), [['proof', 'publish'], ['edit', 'publish']]);
  equal(trace('plan/other')?.causes.length, 0);
});

test('a dense 32-task plan uses the shortest outstanding path and tracks the reviewing desk', async () => {
  const { dependencies } = await import('../src/web/dependencies.js');
  const view = fixture();
  const tasks = view.revisions[0].plan.tasks;
  for (let i = 2; i < 32; i++) tasks.push({ ...tasks[0], id: 'task' + i, dependsOn: tasks.map(task => task.id) });
  view.reviewer = { id: 'person', name: 'QA', title: 'Reviewer', ...agent };
  view.jobs[1] = { ...job, status: 'done' };
  view.jobs.push({ ...job, id: 'review', mode: 'review' });
  const cards = desksFor(view, [runner], 1).flatMap(desk => desk.cards);
  const target = dependencies(cards, 'plan/task31')!;
  equal(target.before.length, 31);
  equal(target.causes.length, 1);
  deepStrictEqual(target.causes[0].map(card => card.desk), ['$reviewer', 'writer']);
});

test('review evidence comes from the submitted implementation in this run and goes away on loss of contact', () => {
  const view = fixture();
  view.reviewer = { id: 'mira', name: 'Mira', title: 'QA', ...agent };
  view.project.repository = 'https://github.com/test/project.git';
  const submission = { sha: 'a'.repeat(40), task: 'write', ref: 'project/write', summary: 'Add chapter', checks: ['npm test'] };
  view.jobs[0] = { ...job, generation: 1, status: 'done', result: { ...submission, sha: 'b'.repeat(40) } };
  view.jobs[1] = { ...job, status: 'done', result: submission };
  view.jobs.push({ ...job, id: 'review', mode: 'review' });
  const reviewer = (now = 1) => desksFor(view, [runner], now)[3];
  equal(reviewer().state, 'Reviewing');
  equal(reviewer().submission?.url, 'https://github.com/test/project/commit/' + submission.sha);
  equal(reviewer(60_000).state, 'Offline');
  equal(reviewer(60_000).contact?.lastSeen, runner.lastSeen);
  equal(reviewer(60_000).submission, undefined);
  view.project.repository = 'local';
  equal(reviewer().submission?.url, undefined);
  equal(reviewer().submission?.sha, submission.sha);
  view.jobs[1].result = { ...submission, task: 'other' };
  equal(reviewer().submission, undefined);
  view.jobs[1].result = null;
  equal(reviewer().submission, undefined);
});

test('only the implementing desk types, while a lead plans and another desk waits', () => {
  const view = fixture();
  view.jobs.push({ ...job, mode: 'draft', taskId: null });
  const desks = desksFor(view, [runner], 1);
  equal(desks[0].state, 'Planning');
  equal(desks[1].state, 'Working');
  equal(desks[2].state, 'Waiting');
});

test('the room wall includes distant zones and ranks failed causes above held work by impact', async () => {
  const { teamWall } = await import('../src/web/wall.js');
  const view = fixture();
  const plan = view.revisions[0].plan;
  plan.roles.push({ ...plan.roles[0], id: 'engineer', title: 'Data engineer' });
  plan.tasks[0].role = 'engineer';
  plan.tasks.push({ ...plan.tasks[1], id: 'deliver', dependsOn: ['edit'] },
    { ...plan.tasks[0], id: 'other', role: 'writer', dependsOn: [] });
  view.jobs[1] = { ...job, status: 'failed' };
  view.jobs.push({ ...job, id: 'other', taskId: 'other', status: 'failed' });
  const wall = teamWall(desksFor(view, [runner], 1));
  deepStrictEqual(wall.items.map(item => item.card.key), ['plan/write', 'plan/other', 'plan/edit', 'plan/deliver']);
  equal(wall.items[0].owner, 'Data engineer');
  equal(wall.items[0].zone, 2);
  equal(wall.items[0].card.impact, 2);
  deepStrictEqual(wall.counts, { Blocked: 4, Active: 0, Done: 0, Pending: 0, Cancelled: 0 });
  view.project.generation++;
  equal(teamWall(desksFor(view, [runner], 1)).items.length, 0);
});

test('the wall separates receipts, acceptance, cancellation, lost contact and last known states', async () => {
  const { teamWall } = await import('../src/web/wall.js');
  const view = fixture();
  const build = (now = 1, stale = false) => teamWall(desksFor(view, [runner], now, [], [], stale));
  equal(build().counts.Active, 1);
  equal(build().stale, false);
  equal(build(1, true).stale, true);
  equal(build(60000).items[0].offline, true);
  equal(build(60000).stale, true);
  view.jobs[1] = { ...job, status: 'done' };
  view.threads = [{ id: 'receipt', taskId: 'write', repository: 'test/project', issue: 4, state: 'uncertain' }];
  equal(build().counts.Pending, 2);
  equal(build().counts.Done, 0);
  view.threads[0].state = 'confirmed';
  view.project.phase = 'cancelled';
  deepStrictEqual(build().counts, { Blocked: 0, Active: 0, Done: 1, Pending: 0, Cancelled: 1 });
});

test('automatic desk mode defers the scene only on constrained devices or connections', async () => {
  const { preferDesks } = await import('../src/web/office-mode.js');
  equal(preferDesks({}), false);
  equal(preferDesks({ hardwareConcurrency: 8, deviceMemory: 4, connection: { effectiveType: '4g' } }), false);
  equal(preferDesks({ hardwareConcurrency: 2 }), true);
  equal(preferDesks({ deviceMemory: 2 }), true);
  equal(preferDesks({ connection: { saveData: true, effectiveType: '4g' } }), true);
  equal(preferDesks({ connection: { effectiveType: 'slow-2g' } }), true);
});

test('a company pause distinguishes outstanding leases from requeued work without rewriting cards', async () => {
  const { teamWall } = await import('../src/web/wall.js');
  const view = fixture();
  const keep = { id: view.project.id, name: view.project.name, generation: 2 };
  const paused = { paused: true };
  const desks = (control: Parameters<typeof desksFor>[6], stale = false) =>
    desksFor(view, [runner], 1, [], [], stale, control);
  const computer = () => desksFor(view, [{ ...runner, control: { paused: true, version: 1 } }], 1, [], [], false, { paused: true, keep });
  equal(computer()[1].state, 'Stop requested');
  equal(teamWall(computer()).counts.Active, 0);
  const pending = desks(paused);
  equal(pending[1].state, 'Stop requested');
  equal(pending[1].stopping, true);
  equal(pending[1].cards[0].state, 'running');
  equal(teamWall(pending).items[0].status, 'Stop requested');
  deepStrictEqual(teamWall(pending).counts, { Active: 0, Pending: 2, Done: 0, Blocked: 0, Cancelled: 0 });
  equal(teamWall(desks(paused, true)).counts.Active, 0);
  equal(desks(paused, true)[1].state, 'Status unknown');
  equal(desks({ paused: true, keep })[1].state, 'Working');
  equal(teamWall(desks({ paused: true, keep })).counts.Active, 1);
  equal(desks({ paused: true, keep: { ...keep, generation: 1 } })[1].state, 'Stop requested');
  equal(teamWall(desksFor(view, [runner], 60000)).counts.Active, 0);
  view.jobs[1] = { ...job, status: 'queued' };
  equal(computer()[1].state, 'Computer paused');
  equal(desks(paused)[1].state, 'Room paused');
  equal(desks(paused)[1].stopping, false);
  equal(desks({ paused: false })[1].state, 'Queued');
  view.jobs.push({ ...job, mode: 'draft', taskId: null });
  equal(desks(paused)[0].state, 'Stop requested');
  equal(desks({ paused: true, keep })[0].state, 'Planning');
});

test('a remote booking follows the remote run even when only one of two rooms is paused', async () => {
  const { roomCards, summarizeCard } = await import('../src/shared/cards.js');
  const view = fixture();
  view.assignments = [{ id: 'writer', name: 'Lee', title: 'Writer', roleId: 'writer' }];
  const other = { ...summarizeCard(roomCards(view)[0]), projectId: 'remote', generation: 4 };
  view.jobs[1] = { ...job, status: 'queued' };
  const desk = (id: string, generation: number) => desksFor(view, [runner], 1, [], [other], false,
    { paused: true, keep: { id, name: 'Room', generation } })[1];
  equal(desk('remote', 4).state, 'Booked elsewhere');
  equal(desk('remote', 4).paused, true);
  equal(desk('remote', 3).state, 'Stop requested');
  equal(desk('project', 2).state, 'Stop requested');
  equal(desk('project', 2).paused, false);
});

test('a transferred task on a paused computer cannot stop a live task at the same desk', async () => {
  const { teamWall } = await import('../src/web/wall.js');
  const view = fixture();
  const edit = view.revisions[0].plan.tasks[1];
  edit.role = 'writer';
  edit.dependsOn = [];
  view.jobs.push({ ...job, id: 'edit-job', taskId: 'edit', runnerId: 'other', status: 'queued' });
  const other = { ...runner, id: 'other', control: { paused: true, version: 1 } };
  const desks = desksFor(view, [runner, other], 1);
  equal(desks[1].state, 'Working');
  const wall = teamWall(desks);
  equal(wall.counts.Active, 1);
  equal(wall.items.find(item => item.card.task.id === 'edit')?.status, 'Computer paused');
  equal(wall.items.find(item => item.card.task.id === 'write')?.status, 'running');
});

test('the approval sheet hides unrelated staffing and compares review computers by identity', async () => {
  const { StaffingComparison } = await import('../src/web/staffing-comparison.js');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const view = fixture();
  const first = view.revisions[0];
  const revision = { ...first, id: 'draft', number: 2, generation: 3, approved: false };
  view.revisions.unshift(revision);
  const reviewer = { id: 'reviewer', title: 'Director', name: 'Mira', ...agent };
  const render = (runnerId: string) => renderToStaticMarkup(createElement(StaffingComparison, {
    revision, view, employees: [{ ...reviewer, paused: false, managerId: null }], staffing: [],
    reviewerId: reviewer.id, computer: { ...agent, runnerId }, computerName: () => 'Same name',
  }));
  equal(render('other').includes('Previous staffing unavailable'), true);
  view.previousApproval = { revisionId: 'unrelated', reviewer, assignments: [] };
  equal(render('other').includes('Mira'), false);
  view.previousApproval.revisionId = first.id;
  equal(render(agent.runnerId).includes('No changes to named assignments'), true);
  const changed = render('other');
  equal(changed.includes('<code>machine</code>'), true);
  equal(changed.includes('<code>other</code>'), true);
  first.department = { id: 'group', version: 1, name: 'QA', director: 'reviewer', directorName: 'Mira', attempts: 2, minutes: 5 };
  equal(render(agent.runnerId).includes('No department'), true);
});

test('a historical failure opens only the same live run, revision, task, assignment and attempt', async () => {
  const { recoveryLinks } = await import('../src/shared/recovery-link.js');
  const view = fixture();
  view.project.phase = 'blocked';
  view.project.base = 'a'.repeat(40);
  view.jobs[1] = { ...job, status: 'failed' };
  const failed = { ...job, status: 'failed' as const, employee: 'Sam', sha: null };
  const frame = { phase: 'blocked' as const, base: view.project.base, delivered: null,
    revision: { number: 1, approved: true }, jobs: [failed] };
  deepStrictEqual([...recoveryLinks(view, 2, frame)], [['job', 'plan/write']]);
  equal(recoveryLinks(view, 1, frame).size, 0);
  for (const update of [{ id: 'other' }, { taskId: 'edit' }, { runnerId: 'other' }, { adapter: 'other' },
    { attempt: 2 }, { status: 'running' as const }, { mode: 'review' as const }]) {
    equal(recoveryLinks(view, 2, { ...frame, jobs: [{ ...failed, ...update }] }).size, 0);
  }
  for (const update of [{ base: 'other' }, { revision: undefined }, { revision: { approved: false, number: 1 } },
    { revision: { approved: true, number: 2 } }, { phase: 'delivered' as const }]) {
    equal(recoveryLinks(view, 2, { ...frame, ...update }).size, 0);
  }
  view.jobs[1].status = 'queued';
  equal(recoveryLinks(view, 2, frame).size, 0);
});

test('a failed transfer keeps its destination and employee on the same card', () => {
  const view = fixture();
  view.assignments = [{ id: 'sam', roleId: 'writer', name: 'Sam', title: 'Writer' }];
  const other = { ...runner, id: 'other', name: 'Studio' };
  const before = desksFor(view, [runner, other], 1)[1];
  view.jobs[1] = { ...job, runnerId: other.id, adapter: 'replacement', status: 'failed', attempt: 2 };
  view.project.phase = 'blocked';
  const after = desksFor(view, [{ ...runner, revoked: true }, other], 1)[1];
  equal(after.contact?.id, other.id);
  equal(after.state, 'Blocked');
  equal(after.adapter, 'replacement');
  equal(after.current?.attempt, 2);
  equal(after.cards[0].key, before.cards[0].key);
  equal(after.cards[0].employeeId, 'sam');
  equal(after.cards[0].runnerId, after.runner?.id);
  equal(desksFor(view, [runner], 1)[1].runner, undefined);
});

test('mixed live and disconnected computers at one desk count only live work in either order', async () => {
  const { teamWall } = await import('../src/web/wall.js');
  const view = fixture();
  Object.assign(view.revisions[0].plan.tasks[1], { role: 'writer', dependsOn: [] });
  view.jobs.push({ ...job, id: 'edit-job', taskId: 'edit', runnerId: 'other' });
  for (const disconnected of ['machine', 'other']) {
    const computers = ['machine', 'other'].map(id => ({ ...runner, id, revoked: id === disconnected }));
    const desks = desksFor(view, computers, 1);
    const wall = teamWall(desks);
    equal(wall.counts.Active, 1);
    equal(wall.counts.Pending, 1);
    equal(wall.stale, true);
    equal(desks[1].state, 'Working');
    equal(desks[1].contact?.revoked, false);
    for (const item of wall.items) {
      equal(item.status, item.card.runnerId === disconnected ? 'Lost contact' : 'running');
    }
  }
});

test('desk actions follow current approved employee IDs, including a reviewer, and never match by name', () => {
  const view = fixture();
  const director = { id: 'chief', name: 'Jo', title: 'Director', paused: false, managerId: null };
  const sam = { id: 'sam', name: 'Sam', title: 'Developer', paused: false, managerId: director.id };
  view.assignments = [{ ...sam, roleId: 'writer' }];
  view.reviewer = { ...director, ...agent };
  const desks = (stale = false) => desksFor(view, [runner], 1, [sam, director], [], stale);
  const first = desks()[1].staffing!;
  equal(first.manager, 'Jo');
  equal(first.canManage, true);
  equal(desks()[0].staffing, undefined);
  equal(desks()[3].staffing?.canManage, true);
  equal(desks()[3].staffing?.manager, 'Owner');
  equal(desks(true)[1].staffing?.canManage, false);
  const snapshot = desksFor(view, [runner], 1, [{ ...sam, id: 'another' }])[1].staffing!;
  equal(snapshot.employee, undefined);
  equal(snapshot.canManage, false);
  equal(desksFor(view, [runner], 1, [{ ...sam, retired: true, paused: true }])[1].staffing?.canManage, false);
  view.revisions[0].id = 'new';
  equal(desks()[1].staffing?.key === first.key, false);
  view.revisions[0].approved = false;
  equal(desks()[1].staffing?.canManage, false);
  view.revisions[0].approved = true;
  view.project.phase = 'delivered';
  equal(desks()[1].staffing?.canManage, false);
});
