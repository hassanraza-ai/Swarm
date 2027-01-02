import assert from 'node:assert/strict';
import test from 'node:test';
import { runOutcomes } from '../src/shared/outcomes.js';
import type { JobView } from '../src/shared/views.js';

const task = { id: 'csv', title: 'Export', role: 'dev', instructions: 'Export', dependsOn: [], acceptance: ['Header'] };
const revision = { id: 'plan', approved: true, number: 2, generation: 2, createdAt: '',
  plan: { tasks: [task], summary: 'Export', roles: [], teams: [], checks: [] } };
const sha = 'a'.repeat(40);
const work: JobView = { id: 'work', label: 'Export', taskId: 'csv', mode: 'implement', runnerId: 'runner',
  generation: 2, adapter: 'demo', status: 'done', attempt: 3, error: null,
  result: { sha, task: 'csv', ref: 'csv', summary: 'Export', checks: [] } };
const review: JobView = { ...work, id: 'review', mode: 'review', attempt: 2, runnerId: 'replacement',
  result: { sha, criteria: [{ passed: true, evidence: 'Header matches' }] } };
const delivery: JobView = { ...work, mode: 'deliver', id: 'delivery', taskId: null,
  result: { sha, base: sha, url: null, branch: 'integration', checks: ['test'] } };

test('a transferred review remains one verdict and delivery cannot cross a revision boundary', () => {
  const jobs = [work, review, { ...delivery, generation: 1 }, { ...review, generation: 1 }];
  assert.equal(runOutcomes({ ...revision, approved: false }, jobs), undefined);
  const report = runOutcomes(revision, jobs)!;
  assert.equal(report.reviewed, 1);
  assert.equal(report.firstPass, 1);
  assert.equal(report.repeated, 0);
  assert.equal(report.delivery, undefined);
  const earlier = runOutcomes({ ...revision, generation: 1 }, jobs)!;
  assert.equal(earlier.passed, 0);
  assert.equal(earlier.delivery?.sha, sha);
  assert.equal(earlier.rows[0].status, 'Incomplete evidence');
});

test('unmatched, partial and interrupted reviews never count as passing evidence', () => {
  for (const result of [null, {}, { sha, criteria: [] },
    { sha: 'b'.repeat(40), criteria: [{ passed: true, evidence: 'Wrong commit' }] },
    { sha, criteria: Array(2).fill({ passed: true, evidence: 'Extra' }) }]) {
    const report = runOutcomes(revision, [work, { ...review, result }])!;
    assert.equal(report.reviewed, 0);
    assert.equal(report.passed, 0);
    assert.equal(report.rows[0].status, 'Incomplete evidence');
  }
  const interrupted = runOutcomes(revision, [work, { ...review, status: 'failed', result: null }])!;
  assert.equal(interrupted.rows[0].status, 'Review interrupted');
  assert.equal(interrupted.reviewed, 0);
  assert.equal(runOutcomes(revision, [{ ...delivery, status: 'failed' }])!.delivery, undefined);
  assert.equal(runOutcomes(revision, [{ ...delivery, result: { sha } }])!.delivery, undefined);
});

test('a negative verdict without a subsequent verdict is not counted as a repeat or a pass', () => {
  const report = runOutcomes(revision, [{ ...work, status: 'queued', result: null },
    { ...review, result: { sha, criteria: [{ passed: false, evidence: 'Missing header' }] } }])!;
  assert.equal(report.reviewed, 1);
  assert.equal(report.firstPass, 0);
  assert.equal(report.repeated, 0);
  assert.equal(report.passed, 0);
  assert.equal(report.rows[0].status, 'Failed criteria');
});
