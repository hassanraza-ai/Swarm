import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadView } from '../src/shared/views.js';
import { readProjectExport } from '../src/web/project-export.js';

const issue = 'https://github.com/Company/Shared/issues/14';
const linked: ThreadView = { id: 'abc', taskId: 'task', repository: 'company/shared', issue: 14, state: 'confirmed' };
const load = (text: string) => readProjectExport(text, [linked, { ...linked, id: 'pending', issue: null }]);

test('map a GitHub view by full issue URL and drop unrelated rows, even in the same repository', () => {
  const result = load('\uFEFFTitle\tURL\tTeam\tStatus\r\n' +
    '"Long\n""title""\twith quotes"\t' + issue + '\tCore\tIn progress\r\n' +
    'Other\t' + issue + '0\tSecret\tHidden\r\nOther\t' + issue.replace('Company', 'Another') + '\tSecret\tHidden');
  assert.equal(result.matches.size, 1);
  const row = result.matches.get(linked.id)!;
  assert.equal(row[0], 'Long\n"title"\twith quotes');
  assert.equal(row[result.team], 'Core');
  assert.equal(row[result.status], 'In progress');
  assert.deepEqual(result.options.map(o => o.name), ['Title', 'Team', 'Status']);
  assert.ok(!JSON.stringify([...result.matches]).includes('Secret'));
});

test('custom columns are opt-in and imported links cannot redirect, select PRs or target other rooms', () => {
  const result = load('Issue URL\tSquad\tStage\n' + issue + '\t\tAwaiting');
  assert.deepEqual([result.status, result.team], [-1, -1]);
  for (const url of [issue.replace('github.com', 'github.com.example'), issue + '?q=1', issue.replace('/issues/', '/pull/'),
    issue.replace('14', 'null'), issue.replace('https:', 'http:'), '14', '<a href="' + issue + '">']) {
    assert.throws(() => load('URL\tStatus\n' + url + '\tReady'));
  }
});

test('ambiguous or malformed exports never produce a partial snapshot', () => {
  for (const bad of ['URL\tStatus\n' + issue + '\tone\n' + issue + '\ttwo',
    'URL\tStatus\tSTATUS\n' + issue + '\tLeft\tRight', 'URL\tStatus\n' + issue + '\t"partial',
    'URL\tStatus\n' + issue + '\tOpen\tExtra', 'URL\tStatus\n' + issue + '\tX\0',
    'Link\tStatus\n' + issue + '\tReady', 'URL\tStatus\n' + issue + '\tOpen\n' + 'x\ty\n'.repeat(10000),
    'URL\tStatus\n' + issue + '\t' + 'x'.repeat(2097152)]) assert.throws(() => load(bad));
});
