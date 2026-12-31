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
