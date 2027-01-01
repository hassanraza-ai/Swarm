import assert from 'node:assert/strict';
import test from 'node:test';
import { staffUsage, type Allocation } from '../src/shared/staff-usage.js';

test('staff usage tracks historic identities across a rename and preserves missing cost coverage', () => {
  const prior: Allocation = { project: 'first', name: 'A', department: 'core', label: 'Support', version: 1,
    employee: 'a', person: 'Sam', used: 3, repeats: 1,
    metrics: { tokens: { value: 50, reports: 1 }, estimateUsd: { value: 0, reports: 1 } } };
  const later = { ...prior, project: 'second', name: 'B', label: 'Help', version: 3,
    metrics: { tokens: { value: 0, reports: 1 }, estimateUsd: { value: 0.5, reports: 2 } } };
  const other = { ...prior, department: 'other', employee: 'b', metrics: undefined };
  const result = staffUsage([later, other, prior]);
  assert.equal(result.used, 9);
  assert.equal(result.repeats, 3);
  assert.deepEqual(result.metrics, { tokens: { value: 50, reports: 2 }, estimateUsd: { value: 0.5, reports: 3 } });
  assert.equal(result.departments[0].name, 'Help');
  assert.equal(result.departments[0].used, 6);
  assert.equal(result.departments[1].metrics, undefined);
  assert.equal(result.employees.length, 2);
  for (const rows of [result.projects, result.employees, result.departments]) {
    assert.equal(rows.reduce((sum, row) => sum + row.used, 0), result.used);
    assert.equal(rows.reduce((sum, row) => sum + row.repeats, 0), result.repeats);
  }
});
