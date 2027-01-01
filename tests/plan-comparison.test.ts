import { deepStrictEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { Plan } from '../src/shared/protocol.js';
import { baselines, changes, commandText } from '../src/web/plan-comparison.js';

const plan: Plan = {
  summary: 'Check release', checks: [{ executable: 'npm', args: ['test'] }],
  teams: [{ id: 'docs', name: 'Docs', mission: 'Write docs' }],
  roles: [{ id: 'docs', title: 'Editor', team: 'docs', agent: { runnerId: 'pc-1', adapter: 'demo' } }],
  tasks: ['docs', 'other'].map(id => ({
    id, title: 'Heading', role: 'docs', dependsOn: [], instructions: 'Edit', acceptance: ['OK'],
  })),
};

test('review prefers the latest approval across drafts and ignores current and future records', () => {
  const revision = (number: number, approved: boolean) => ({
    id: 'r' + number, number, generation: number, createdAt: '', approved, plan,
  });
  const current = revision(5, false);
  const history = [revision(1, true), revision(6, true), current, revision(4, false), revision(2, true), revision(3, false)];
  const result = baselines(history, current);
  equal(result.preferred.id, 'r2');
  deepStrictEqual(result.earlier.map(row => row.number), [4, 3, 2, 1]);
  equal(history[0].number, 1);
  equal(baselines(history.filter(row => !row.approved), current).preferred.id, 'r4');
  equal(baselines([current], current).preferred, undefined);
});

test('equal titles and shared IDs across teams, roles and tasks keep independent field changes', () => {
  const next = structuredClone(plan);
  next.teams[0].mission = 'Translate';
  next.roles[0].agent = { adapter: 'new', runnerId: 'pc-2' };
  next.tasks[1].dependsOn.push('docs');
  next.tasks[1].acceptance = ['Translated', 'Reviewed'];
  const diff = changes(plan, next);
  deepStrictEqual(diff.map(row => row.key), ['Team/docs', 'Role/docs', 'Task/other']);
  deepStrictEqual(diff[1].edits, [
    { label: 'Computer', from: ['pc-1'], to: ['pc-2'] },
    { label: 'Adapter', from: ['demo'], to: ['new'] },
  ]);
  deepStrictEqual(diff[2].edits, [
    { label: 'Dependencies', from: [], to: ['docs'] },
    { label: 'Acceptance', from: ['OK'], to: ['Translated', 'Reviewed'] },
  ]);
  deepStrictEqual(changes(plan, { ...plan, tasks: [...plan.tasks].reverse() }).map(item => item.key), ['Plan/order']);
  next.roles[0].agent = { adapter: 'demo', runnerId: 'pc-1' };
  deepStrictEqual(changes(plan, { ...plan, roles: next.roles }), []);
});

test('commands retain argument boundaries, whitespace, direction marks and execution order', () => {
  const command = { executable: 'node', args: ['', 'a  b', 'a\nb', 'a\u202eb', 'a\\u202eb'] };
  equal(commandText(command), String.raw`node "" "a  b" "a\nb" "a\u202eb" "a\\u202eb"`);
  const checks = [...plan.checks, command];
  const result = changes({ ...plan, checks }, { ...plan, checks: [...checks].reverse() });
  deepStrictEqual(result[0].edits, [{ label: 'Commands',
    from: ['npm "test"', commandText(command)], to: [commandText(command), 'npm "test"'] }]);
});
