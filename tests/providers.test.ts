import { changeRunner } from '../src/server/runner-control.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { measurement } from '../src/shared/metering.js';
import { recordUsage, runUsage } from '../src/server/usage.js';
import { migrate } from '../src/server/db.js';
import { runAdapter } from '../src/runner/adapter.js';
import { claudeArgs, parseClaude } from '../src/runner/claude.js';
import { configSchema, manifest, registration } from '../src/runner/config.js';
import { instructionsFor } from '../src/runner/provider.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import * as workflow from '../src/server/workflow.js';
import { adapterJob, agentModes, runnerRegistration } from '../src/shared/protocol.js';

const claude = { name: 'lead', builtin: 'claude' as const, maxBudgetUsd: 0.5 };
const base = { server: 'https://example.com', name: 'Laptop', publisher: true };
const job = adapterJob.parse({
  version: 1, attempt: 1, label: 'Audit', adapter: 'lead', mode: 'investigate', id: randomUUID(),
  project: { id: randomUUID(), name: 'Example', branch: 'main', generation: 1, repository: 'local',
    localRepository: '/secret-repo', objective: 'Inspect code', constraints: '', base: 'a'.repeat(40) },
  workspace: '/secret-worktree', townHall: { url: 'http://127.0.0.1:8044', token: 's'.repeat(43) },
  input: { discussion: [{ author: 'Owner', role: 'Owner', generation: 1, text: 'Preserve API',
    createdAt: new Date().toISOString(), id: randomUUID(), kind: 'owner', jobId: null, replyTo: null }] },
});

test('registration publishes adapter capabilities without commands, credentials or flags', () => {
  const registered = registration(configSchema.parse({ ...base, adapters: [
    claude, { name: 'codex', builtin: 'codex' }, { name: 'demo', builtin: 'reference' },
    { name: 'external', modes: ['implement'], command: '/secret-executable', args: ['secret-token'] },
  ] }));
  assert.doesNotMatch(JSON.stringify(registered), /secret/);
  assert.deepEqual(registered.adapters.map(a => a.manifest?.provider), ['claude', 'codex', 'reference', 'process']);
  assert.deepEqual(registered.adapters.map(a => a.manifest?.discussion), ['snapshot', 'live', 'snapshot', 'live']);
  assert.equal(registered.adapters[0].manifest?.maxBudgetUsd, 0.5);
  assert.equal(registered.adapters[3].manifest?.stream, 'events');
  assert.equal(runnerRegistration.safeParse({ ...base, slots: 1,
    adapters: [{ name: 'lead', modes: ['investigate'], manifest: { ...manifest(claude), maxBudgetUsd: undefined } }],
  }).success, false);
  for (const maxBudgetUsd of [undefined, -1, 0, 0.001, 10001, Infinity, '10']) {
    assert.equal(configSchema.safeParse({ ...base, adapters: [{ ...claude, maxBudgetUsd }] }).success, false);
  }
  assert.equal(configSchema.safeParse({ ...base, adapters: [{
    builtin: 'claude', name: 'ambiguous', command: 'something', modes: ['implement'],
  }] }).success, false);
});

test('provider measurements reject foreign fields, impossible token counts and non-finite estimates', () => {
  for (const usage of [
    { provider: 'claude', estimateUsd: Infinity }, { provider: 'claude', estimateUsd: -1 },
    { provider: 'gemini', tokens: 1.1 }, { provider: 'gemini', tokens: Number.MAX_SAFE_INTEGER },
    { provider: 'opencode', requests: 0 }, { provider: 'opencode', requests: 2, estimateUsd: 0 },
    { provider: 'process', tokens: 55 }, { provider: 'gemini', tokens: 10, extra: 'private' },
  ]) assert.equal(measurement.safeParse(usage).success, false);
  assert.ok(measurement.safeParse({ provider: 'claude', estimateUsd: 0 }).success);
  assert.ok(measurement.safeParse({ provider: 'opencode', requests: 1 }).success);
});

test('provider instructions omit paths and relay credentials and restrict writes by assignment', () => {
  for (const mode of agentModes) {
    const request = { ...job, mode };
    const args = claudeArgs(request, 0.5);
    const flag = (name: string) => args[args.indexOf(name) + 1];
    assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
    assert.equal(flag('--permission-mode'), 'dontAsk');
    assert.equal(flag('--tools'), mode === 'implement' ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep');
    assert.equal(flag('--allowedTools'), flag('--tools'));
    assert.equal(flag('--max-budget-usd'), '0.5');
    assert.equal(JSON.parse(flag('--json-schema')).type, 'object');
    for (const live of [true, false]) {
      const prompt = instructionsFor(request, live);
      assert.equal(prompt.includes('live Swarm'), live);
      assert.match(prompt, /Preserve API/);
      assert.doesNotMatch(prompt, /secret-|127\.0\.0\.1|s{43}/);
    }
  }
});

test('Claude validates structured results by stage and keeps invalid output out of diagnostics', () => {
  const result = { summary: 'Inspected', findings: ['No scripts'] };
  const output = { type: 'result', subtype: 'success', is_error: false, structured_output: result, total_cost_usd: 0.02 };
  assert.deepEqual(parseClaude(job, JSON.stringify(output)), { result, estimate: 0.02 });
  assert.throws(() => parseClaude({ ...job, mode: 'review' }, JSON.stringify(output)), /invalid review/);
  for (const value of ['secret', JSON.stringify({ ...output, is_error: true, result: 'secret' }),
    JSON.stringify({ ...output, structured_output: 'secret' }),
    JSON.stringify({ ...output, subtype: 'error_max_budget_usd', result: 'secret' })]) {
    assert.throws(() => parseClaude(job, value), (err: Error) => !err.message.includes('secret'));
  }
});

test('the runner refuses unregistered Claude invocation or a changed manifest before starting a CLI', async () => {
  for (const expectedManifest of [undefined, manifest({ ...claude, maxBudgetUsd: 0.6 }),
    manifest({ name: 'lead', builtin: 'codex' })]) {
    await assert.rejects(runAdapter(claude, { ...job, expectedManifest }, new AbortController().signal,
      () => assert.fail('must not launch')), /does not match registration/);
  }
});

test('a project remembers its provider across restarts and refuses a budget change before spending an attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-provider-'));
  let store = await LocalStore.open(root);
  const register = (maxBudgetUsd: number) => store.setLocalRunner(registration(configSchema.parse({
    ...base, adapters: [{ ...claude, maxBudgetUsd }],
  })));
  try {
    let token = await register(0.5);
    const project = await store.createProject({ name: 'Example', repository: 'local', branch: 'main',
      constraints: '', objective: 'Inspect', runnerIds: [localRunnerId], publisherId: localRunnerId,
      lead: { runnerId: localRunnerId, adapter: 'lead' }, limits: { attempts: 1, minutes: 1 } });
    const inspect = await store.claim(token);
    assert.ok(inspect && inspect.job.mode === 'inspect');
    await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
      inspect.job.id, inspect.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
    await store.stop();
    store = await LocalStore.open(root);
    token = await register(5);
    assert.equal(await store.claim(token), null);
    const detail = await store.detail(project);
    const failed = detail.jobs.find(j => j.status === 'failed');
    assert.ok(failed && failed.error?.includes('capabilities changed'));
    assert.equal(detail.project.budget?.used, 0);
    token = await register(0.5);
    await store.transaction({ project }, db => workflow.retry(db, project, failed.id, 0));
    const restored = await store.claim(token);
    assert.equal(restored?.job.mode, 'delegate');
    assert.deepEqual(restored?.job.expectedManifest, manifest(claude));
    assert.equal(restored?.job.liveDiscussion, undefined);
    assert.ok(restored?.job.input.discussion);
    await store.transaction({ project }, async db => {
      await recordUsage(db, restored.job.id, restored.job.attempt, restored.job.expectedManifest,
        { provider: 'claude', estimateUsd: 0.01234 });
      await workflow.complete(db, await workflow.identifyRunner(db, token), restored.job.id, restored.lease,
        { ok: false, error: 'Verification failed after provider returned' });
    });
    await store.stop();
    store = await LocalStore.open(root);
    const report = await store.transaction({ project, readOnly: true }, db => runUsage(db, project, 1, 0));
    assert.deepEqual(report.groups[0].metrics, { estimateUsd: { value: 0.01234, reports: 1 } });
    assert.deepEqual(report.attempts[0].metrics, report.groups[0].metrics);
    const company = await store.companyUsage();
    assert.deepEqual(company.metrics, report.groups[0].metrics);
    assert.deepEqual(company.providers[0].metrics, company.metrics);
  } finally {
    await store.stop();
    await rm(root, { force: true, recursive: true });
  }
});

test('automatic failover skips paused computers, different providers and changed per-attempt limits', {
  skip: !process.env.SWARM_TEST_DATABASE_URL,
}, async () => {
  const namespace = 'swarm_provider_' + randomUUID().replaceAll('-', '');
  const db = new pg.Pool({ connectionString: process.env.SWARM_TEST_DATABASE_URL, options: '-c search_path=' + namespace });
  try {
    await db.query('CREATE SCHEMA ' + namespace);
    await migrate(db);
    const ids = [];
    for (const [index, adapter] of [claude, { name: 'lead', builtin: 'codex' },
      { ...claude, maxBudgetUsd: 1 }, claude, claude].entries()) {
      const id = randomUUID();
      const config = configSchema.parse({ ...base, name: 'Runner ' + index, adapters: [adapter] });
      await db.query('INSERT INTO runners(id,token_hash,registration) VALUES($1,$2,$3)', [id, workflow.hash(id), registration(config)]);
      ids.push(id);
    }
    const project = await workflow.createProject(db, { name: 'Example', repository: 'https://github.com/fixture/example',
      objective: 'Audit', constraints: '', branch: 'main', runnerIds: ids, publisherId: ids[3],
      lead: { runnerId: ids[0], adapter: 'lead' } });
    await db.query("UPDATE jobs SET mode='investigate',adapter='lead' WHERE project_id=$1", [project]);
    await changeRunner(db, ids[3], { version: 0, paused: true });
    await db.query('UPDATE runners SET revoked=true WHERE id=$1', [ids[0]]);
    await workflow.reap(db);
    const getJob = async (id: string) => workflow.claim(db, await workflow.identifyRunner(db, id));
    assert.equal(await getJob(ids[1]), null);
    assert.equal(await getJob(ids[2]), null);
    await assert.rejects(changeRunner(db, ids[0], { version: 0, paused: true }), /revoked/);
    assert.equal(await getJob(ids[3]), null);
    const claim = await getJob(ids[4]);
    assert.equal(claim?.job.project.id, project);
    assert.deepEqual(claim?.job.expectedManifest, manifest(claude));
    assert.equal(claim?.job.liveDiscussion, undefined);
  } finally {
    await db.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await db.end();
  }
});
