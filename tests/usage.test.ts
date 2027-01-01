import { staffUsage, type StaffUsage } from '../src/shared/staff-usage.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { configSchema, registration } from '../src/runner/config.js';
import { poll } from '../src/runner/poll.js';
import { createApp } from '../src/server/app.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { runUsage } from '../src/server/usage.js';
import { answer, requestRevision } from '../src/server/workflow.js';
import type { RunUsage } from '../src/shared/views.js';

test('a loopback runner preserves partial token coverage and explicit zero across package restart', {
  timeout: 60000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-usage-'));
  const home = join(root, 'home');
  let store = await LocalStore.open(home);
  const server = createServer().listen(0, '127.0.0.1');
  const controller = new AbortController();
  const previous = [process.env.SWARM_GEMINI_API_KEY, process.env.SWARM_GEMINI_CLI_JS];
  let runner: Promise<void> | undefined;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    server.on('request', createApp(store, { origin }));
    const config = configSchema.parse({
      server: origin, name: 'Local', publisher: true, workRoot: join(root, 'work'),
      adapters: [{ name: 'fixture', builtin: 'gemini', model: 'gemini-test', maxTurns: 1 }],
    });
    const token = await store.setLocalRunner(registration(config));
    const project = await store.createProject({
      name: 'Usage', repository: 'local', objective: 'Check token reporting', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'fixture' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
      limits: { attempts: 3, minutes: 1 },
    });
    // Supply a local CLI fixture. No provider executable or network account.
    const entry = join(root, 'fixture.mjs');
    process.env.SWARM_GEMINI_CLI_JS = entry;
    process.env.SWARM_GEMINI_API_KEY = 'unused-fixture';
    let question: string | null = null;
    for (const total of [7, undefined, 0]) {
      const data = {
        response: JSON.stringify({ investigations: [], question: { prompt: 'More?', options: [] } }),
        stats: { models: total === undefined ? {} : { fixture: { tokens: { total } } } },
      };
      await writeFile(entry, 'process.stdin.resume(); console.log(JSON.stringify(' + JSON.stringify(data) + '));');
      if (!question) runner = poll(config, token, controller.signal);
      else await store.transaction({ project }, db => answer(db, project, question!, 'Continue'));
      const deadline = Date.now() + 15000;
      while (true) {
        const view = await store.detail(project);
        assert.notEqual(view.project.phase, 'blocked', view.jobs.find(j => j.error)?.error ?? '');
        if (view.project.questionJob) {
          question = view.project.questionJob;
          break;
        }
        assert.ok(Date.now() < deadline, 'The fixture did not request an owner decision');
        await delay(100);
      }
    }
    controller.abort();
    await runner;
    const response = await fetch(origin + '/api/v1/projects/' + project + '/usage?generation=1');
    assert.equal(response.status, 200);
    const report: RunUsage = await response.json();
    const totals: StaffUsage = await (await fetch(origin + '/api/v1/departments/usage')).json();
    assert.equal(totals.used, 3);
    assert.deepEqual(totals.metrics, { tokens: { value: 7, reports: 2 } });
    assert.equal(totals.departments[0].id, null);
    assert.equal(totals.employees[0].id, null);
    assert.deepEqual(totals.projects[0].metrics, totals.metrics);
    assert.doesNotMatch(JSON.stringify(totals), /More\?|unused-fixture|Check token reporting/);
    assert.equal(report.total, 3);
    assert.deepEqual(report.groups[0].metrics, { tokens: { value: 7, reports: 2 } });
    assert.deepEqual(report.attempts.map(row => row.metrics?.tokens?.value), [0, undefined, 7]);
    const unbounded = await store.createProject({
      name: 'Usage', repository: 'local', objective: 'Private second brief', constraints: '', branch: 'main',
      lead: { runnerId: localRunnerId, adapter: 'fixture' }, runnerIds: [localRunnerId], publisherId: localRunnerId,
    });
    const finance = await store.companyUsage();
    assert.deepEqual(await (await fetch(origin + '/api/v1/company/usage')).json(), finance);
    assert.equal(finance.used, 3);
    assert.deepEqual(finance.rooms.map(r => [r.id, r.limit]), [[project, 3], [unbounded, null]]);
    assert.equal(finance.providers[0].provider, 'gemini');
    assert.deepEqual(finance.metrics, { tokens: { value: 7, reports: 2 } });
    assert.deepEqual(finance.employees, [{ employeeId: null, used: 3, repeats: 0, metrics: finance.metrics }]);
    assert.doesNotMatch(JSON.stringify(finance), /Private second brief|fixture|unused|Check token|runnerId/);
    await store.stop();
    store = await LocalStore.open(home);
    assert.deepEqual(staffUsage(await store.allocations()), totals);
    assert.deepEqual(await store.companyUsage(), finance);
    assert.deepEqual(await store.transaction({ project, readOnly: true }, db => runUsage(db, project, 1, 0)), report);
    await store.transaction({ project }, db => requestRevision(db, project, 'Fresh run'));
    const revised = await store.companyUsage();
    assert.equal(revised.used, 0);
    assert.deepEqual(staffUsage(await store.allocations()), totals, 'historic totals retain the previous run');
    assert.equal(revised.rooms.find(row => row.id === project)?.generation, 2);
    assert.equal(revised.metrics, undefined);
    assert.deepEqual(revised.providers, []);
  } finally {
    controller.abort();
    await runner;
    server.closeAllConnections();
    server.close();
    await store.stop();
    if (previous[0] === undefined) delete process.env.SWARM_GEMINI_API_KEY;
    else process.env.SWARM_GEMINI_API_KEY = previous[0];
    if (previous[1] === undefined) delete process.env.SWARM_GEMINI_CLI_JS;
    else process.env.SWARM_GEMINI_CLI_JS = previous[1];
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
