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
  const { changes } = await import('../src/web/review.js');
  const task = (id: string) => ({ id, title: id, role: 'writer', instructions: 'Create file', acceptance: ['Readable'], dependsOn: [] });
  const plan = { tasks: [task('same'), task('edit'), task('remove')], summary: 'Write docs', teams: [], roles: [], checks: [] };
  deepStrictEqual(changes(plan, { ...plan,
    roles: [{ id: 'writer', title: 'Writer', team: 'docs', agent: { runnerId: 'pc', adapter: 'reference' } }],
    checks: [{ executable: 'npm', args: ['test'] }],
    tasks: [task('add'), task('same'), { ...task('edit'), acceptance: ['Readable', 'Tested'] }],
  }), { added: ['add'], removed: ['remove'], edited: ['edit'], checks: true, team: true, summary: false });
});

test('a shared blocker gets one inbox entry, ranked by impact with a direct task route', () => {
  const blocked = (id: string, affected: number): ProjectSummary => ({
    id, name: id, phase: 'blocked', updatedAt: '2026-01-01', repository: 'local',
    blocker: { label: 'Build', affected, count: 2, taskKey: 'current/build' },
  });
  const entries = attention([blocked('small', 1), blocked('big', 4)]);
  deepStrictEqual(entries.map(entry => [entry.project.id, entry.section]), [['big', 'Tasks'], ['small', 'Tasks']]);
});
