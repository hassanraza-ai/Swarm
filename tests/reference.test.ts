import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { adapterJob } from '../src/shared/protocol.js';

test('the reference reviewer accepts Windows and Unix checkouts and identifies missing or incorrect titles', async () => {
  const { runAdapter } = await import(new URL('../dist/runner/adapter.js', import.meta.url).href) as typeof import('../src/runner/adapter.js');
  const workspace = await mkdtemp(join(tmpdir(), 'swarm-title-'));
  try {
    const task = { id: 'first', title: 'First file', instructions: 'Create it', role: 'writer', dependsOn: [], acceptance: ['Correct title'] };
    const job = adapterJob.parse({
      id: randomUUID(), version: 1, attempt: 1, label: 'Review', adapter: 'reference', mode: 'review', workspace,
      project: { id: randomUUID(), name: 'Test', repository: 'local', objective: 'Test',
        constraints: '', branch: 'main', generation: 1, base: 'a'.repeat(40) },
      input: { task, plan: {
        summary: 'Demo', tasks: [task], teams: [{ id: 'team', name: 'Team', mission: 'Demo' }],
        roles: [{ id: 'writer', title: 'Writer', team: 'team', agent: { runnerId: randomUUID(), adapter: 'reference' } }],
        checks: [{ executable: 'node', args: ['--version'] }],
      } },
    });
    const path = join(workspace, 'swarm-demo', 'first.txt');
    await mkdir(join(workspace, 'swarm-demo'));
    for (const [content, expected] of [['First file\r\n', true], ['First file\n', true], ['First file \r\n', false], [null, false]] as const) {
      if (content) await writeFile(path, 'Swarm demonstration · ' + content);
      else await rm(path);
      const verdict = await runAdapter({ name: 'reference', builtin: 'reference' }, job, AbortSignal.timeout(10000), () => {});
      assert.ok('criteria' in verdict);
      assert.equal(verdict.criteria[0].passed, expected, JSON.stringify(content));
    }
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
