import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runAdapter } from '../src/runner/adapter.js';
import { configSchema, manifest, registration } from '../src/runner/config.js';
import { geminiEnvironment, geminiPolicy, parseGemini } from '../src/runner/gemini.js';
import { adapterJob, agentModes, runnerRegistration } from '../src/shared/protocol.js';

const adapter = { name: 'writer', builtin: 'gemini' as const, model: 'gemini-2.5-flash', maxTurns: 7 };
const job = adapterJob.parse({
  id: randomUUID(), version: 1, attempt: 1, label: 'Inspection', mode: 'investigate', adapter: adapter.name,
  workspace: tmpdir(), expectedManifest: manifest(adapter),
  project: { id: randomUUID(), name: 'Example', repository: 'local', branch: 'main', base: 'a'.repeat(40),
    objective: 'Investigate', generation: 1, constraints: '' }, input: {},
});

test('Gemini requires a model and a finite turn limit and both are pinned to the job', async () => {
  const base = { name: 'Runner', server: 'https://example.com' };
  for (const patch of [{ maxTurns: 0 }, { maxTurns: 101 }, { maxTurns: 1.5 }, { maxTurns: undefined },
    { model: '--verbose' }, { model: 'gemini-with spaces' }, { model: undefined }, { key: 'forbidden' }]) {
    assert.equal(configSchema.safeParse({ ...base, adapters: [{ ...adapter, ...patch }] }).success, false);
  }
  const value = registration(configSchema.parse({ ...base, adapters: [adapter] }));
  const entry = value.adapters[0];
  assert.deepEqual(entry.manifest?.gemini, { model: adapter.model, maxTurns: 7 });
  assert.equal(entry.manifest?.usage, 'tokens');
  assert.equal(entry.manifest?.discussion, 'snapshot');
  assert.equal(runnerRegistration.safeParse({ ...value, adapters: [
    { ...entry, manifest: { ...entry.manifest, gemini: undefined } },
  ] }).success, false);
  for (const expectedManifest of [undefined, manifest({ ...adapter, maxTurns: 8 }),
    manifest({ ...adapter, model: 'gemini-test' })]) {
    await assert.rejects(runAdapter(adapter, { ...job, expectedManifest }, new AbortController().signal,
      () => assert.fail('must not start a provider')), /does not match registration/);
  }
});

test('Gemini gets an isolated profile and file tools with writes reserved for implementation', () => {
  const env = geminiEnvironment('/tmp/empty', 'fixture-only');
  assert.equal(env.GEMINI_API_KEY, 'fixture-only');
  assert.equal(env.HOME, env.GEMINI_CLI_HOME);
  assert.equal(Object.keys(env).some(key => /^(SWARM_|GITHUB_|GH_|GOOGLE_|NODE_OPTIONS|DATABASE_URL)/.test(key)), false);
  for (const mode of agentModes) {
    const policy = geminiPolicy(mode);
    assert.match(policy, /toolName = "\*"\ndecision = "deny"/);
    assert.match(policy, /"read_file"/);
    assert.equal(policy.includes('"write_file"'), mode === 'implement');
    assert.equal(policy.includes('"replace"'), mode === 'implement');
    assert.doesNotMatch(policy, /run_shell|web_fetch|mcp_/);
  }
});

test('Gemini validates the final answer, counts reported tokens and never replays private diagnostics', () => {
  const result = { summary: 'Done', findings: ['Checked schema'] };
  const envelope = { response: JSON.stringify(result), stats: { models: {
    a: { tokens: { total: 212 } }, b: { tokens: { total: 43 } },
  } } };
  assert.deepEqual(parseGemini(job, JSON.stringify(envelope)), { result, tokens: 255 });
  assert.deepEqual(parseGemini(job, JSON.stringify({ response: '```json\n' + envelope.response + '\n```' })),
    { result, tokens: undefined });
  assert.throws(() => parseGemini({ ...job, mode: 'review' }, JSON.stringify(envelope)), /invalid review/);
  for (const bad of ['private', JSON.stringify({ ...envelope, error: 'private' }),
    JSON.stringify({ response: 'private' }), JSON.stringify({ response: envelope.response + ' private' })]) {
    assert.throws(() => parseGemini(job, bad), (err: Error) => !err.message.includes('private'));
  }
});

test('cancelling Gemini stops the child and removes its private session directory', { timeout: 20000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-cancel-provider-'));
  const previousKey = process.env.SWARM_GEMINI_API_KEY;
  const previousEntry = process.env.SWARM_GEMINI_CLI_JS;
  const controller = new AbortController();
  try {
    const marker = join(root, 'started');
    const entry = join(root, 'fixture.mjs');
    await writeFile(entry, [
      'import { writeFileSync } from "node:fs";',
      'writeFileSync(' + JSON.stringify(marker) + ', process.env.HOME);',
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    process.env.SWARM_GEMINI_API_KEY = 'fixture-only';
    process.env.SWARM_GEMINI_CLI_JS = entry;
    const pending = runAdapter(adapter, { ...job, workspace: root }, controller.signal, () => {});
    const ended = assert.rejects(pending, /cancel test/);
    let home = '';
    for (let step = 0; !home && step < 160; step++) {
      await delay(50);
      home = await readFile(marker, 'utf8').catch(() => '');
    }
    controller.abort(new Error('cancel test'));
    await ended;
    assert.ok(home);
    await assert.rejects(stat(home), { code: 'ENOENT' });
  } finally {
    controller.abort();
    if (previousKey === undefined) delete process.env.SWARM_GEMINI_API_KEY;
    else process.env.SWARM_GEMINI_API_KEY = previousKey;
    if (previousEntry === undefined) delete process.env.SWARM_GEMINI_CLI_JS;
    else process.env.SWARM_GEMINI_CLI_JS = previousEntry;
    await rm(root, { recursive: true, force: true });
  }
});
