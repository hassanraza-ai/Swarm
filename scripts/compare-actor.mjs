// Deterministic, offline worktree boundary test for comparisons.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

let data = '';
for await (const chunk of process.stdin.setEncoding('utf8')) data += chunk;
const { input, project, mode, townHall } = JSON.parse(data);
assert.equal(townHall, undefined);
assert.ok(!input.discussion?.length);
assert.equal(input.commits.length, 0);
assert.equal(input.plan.tasks.length, 1);
assert.equal(input.plan.tasks[0].id, input.task.id);
assert.equal(input.plan.roles.length, 1);
assert.equal(input.plan.roles[0].id, input.task.role);

const tie = project.name.startsWith('Tie');
const neither = project.name.startsWith('Neither');
const answer = 'result.txt';
let result;
if (mode === 'implement') {
  const author = input.employee.name;
  assert.ok(['Sam', 'Kai'].includes(author));
  assert.equal(existsSync(answer), false);
  assert.equal(input.submission, undefined);
  const pass = !neither && (tie || author === 'Kai');
  writeFileSync(answer, (pass ? 'Ready' : 'Draft') + ' by ' + author + '\n');
  result = { summary: 'Prepared the report', checks: [] };
} else {
  assert.equal(mode, 'review');
  assert.equal(input.employee.name, 'Ava');
  const text = readFileSync(answer, 'utf8');
  assert.match(text, /^(Ready|Draft) by (Sam|Kai)\n$/);
  assert.equal(input.submission.task, input.task.id);
  const passed = text.startsWith('Ready');
  result = { criteria: input.task.acceptance.map(() => ({
    passed, evidence: passed ? 'The report starts with Ready.' : 'Found a draft heading.',
  })) };
}
console.log(JSON.stringify({ type: 'result', result }));
