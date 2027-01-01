import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { runAdapter } from '../src/runner/adapter.js';
import { configSchema, manifest, registration } from '../src/runner/config.js';
import { localModel } from '../src/runner/local-model.js';
import { openCodeEnvironment, parseOpenCode } from '../src/runner/opencode.js';
import { adapterJob, agentModes } from '../src/shared/protocol.js';

const adapter = { name: 'research', builtin: 'opencode' as const, port: 8080, model: 'local:small', maxRequests: 3 };
const job = adapterJob.parse({
  id: randomUUID(), version: 1, attempt: 1, mode: 'investigate', label: 'Check', adapter: adapter.name,
  project: { id: randomUUID(), name: 'Reports', generation: 1, repository: 'local', base: null, branch: 'main',
    objective: 'Inspect', constraints: '' }, input: {}, workspace: '/example',
});

test('OpenCode registration pins the loopback port, model and request allowance', async () => {
  const base = { server: 'https://example.com', name: 'Test' };
  for (const patch of [{ port: 0 }, { port: 65536 }, { port: 3.5 }, { model: '--flag' }, { model: 'other/model' },
    { model: 'constructor' }, { maxRequests: 0 }, { maxRequests: 101 }, { baseURL: 'http://example.com' }]) {
    assert.equal(configSchema.safeParse({ ...base, adapters: [{ ...adapter, ...patch }] }).success, false);
  }
  const profile = registration(configSchema.parse({ ...base, adapters: [adapter] })).adapters[0].manifest;
  assert.deepEqual(profile?.opencode, { model: adapter.model, port: 8080, maxRequests: 3 });
  assert.equal(profile?.discussion, 'snapshot');
  for (const expectedManifest of [undefined, manifest({ ...adapter, port: 9999 }),
    manifest({ ...adapter, model: 'another' }), manifest({ ...adapter, maxRequests: 7 })]) {
    await assert.rejects(runAdapter(adapter, { ...job, expectedManifest }, new AbortController().signal,
      () => assert.fail('must not launch')), /registration/);
  }
});

test('OpenCode receives only a private profile and file tools appropriate to the stage', () => {
  for (const mode of agentModes) {
    const env = openCodeEnvironment('/temp', adapter, mode, { key: 'private', url: 'http://127.0.0.1:5000/v1' });
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(config.enabled_providers, ['swarm']);
    assert.equal(config.permission['*'], 'deny');
    assert.equal(config.permission.external_directory, 'deny');
    assert.equal(config.permission.edit, mode === 'implement' ? 'allow' : 'deny');
    assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
    assert.equal(config.share, 'disabled');
    assert.ok(!Object.keys(env).some(key => /^(SWARM_|GH_|GITHUB_|ANTHROPIC_|OPENAI_|GOOGLE_|DATABASE_URL)/.test(key)));
  }
});

test('OpenCode accepts only a complete final step and rejects malformed events without exposing data', () => {
  const findings = { summary: 'Checked', findings: ['Verified'] };
  const start = { type: 'step_start' };
  const end = { type: 'step_finish', part: { reason: 'stop', tokens: { total: 21 } } };
  const tool = { type: 'step_finish', part: { reason: 'tool-calls', tokens: { total: 42 } } };
  const answer = { type: 'text', part: { text: JSON.stringify(findings) } };
  const events = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\r\n');
  assert.deepEqual(parseOpenCode(job, events(start, { type: 'tool_use' }, tool, start, answer, end)),
    { result: findings, tokens: 63 });
  assert.equal(parseOpenCode(job, events(start, answer, { type: 'step_finish', part: { reason: 'stop' } })).tokens, undefined);
  for (const output of [events(start, answer), events(start, answer, tool), events(start, answer, end, start),
    events(start, answer, end, { type: 'error', message: 'private' }), events(start, { type: 'text', part: { text: 'private' } }, end)]) {
    assert.throws(() => parseOpenCode(job, output), (error: Error) => !error.message.includes('private'));
  }
});

async function exercise(listener: RequestListener, check: (call: (key?: string, model?: string) => Promise<Response>,
  relay: Awaited<ReturnType<typeof localModel>>, controller: AbortController) => Promise<void>) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const controller = new AbortController();
  const relay = await localModel({ ...adapter, maxRequests: 1, port: (server.address() as AddressInfo).port }, controller.signal);
  try {
    await check((key = relay.key, model = adapter.model) => fetch(relay.url + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify({ model }),
    }), relay, controller);
  } finally {
    await relay.close();
    server.closeAllConnections();
    server.close();
  }
}

test('local model counts requests before forwarding and strips authorization', async () => {
  let count = 0;
  await exercise((req, res) => {
    count++;
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.url, '/v1/chat/completions');
    res.end('fixture');
  }, async (call, relay) => {
    assert.equal((await call('wrong')).status, 403);
    assert.equal(relay.count(), 0);
    assert.equal(await (await call()).text(), 'fixture');
    assert.equal((await call()).status, 429);
    assert.equal(count, 1);
    assert.match(relay.signal.reason.message, /request limit/);
  });
});

test('local model refuses a changed model, redirects and in-flight work after cancellation', async () => {
  let calls = 0;
  const redirect: RequestListener = (_, res) => {
    calls++;
    res.writeHead(307, { Location: '/other' }).end();
  };
  await exercise(redirect, async call => assert.equal((await call(undefined, 'other')).status, 502));
  assert.equal(calls, 0);
  await exercise(redirect, async call => assert.equal((await call()).status, 502));
  assert.equal(calls, 1);
  let disconnected: Promise<unknown> | undefined;
  await exercise((_, res) => {
    disconnected = once(res, 'close');
    res.write('partial');
  }, async (call, relay, controller) => {
    const stream = await call();
    controller.abort();
    await assert.rejects(stream.text());
    await disconnected;
    assert.ok(relay.signal.aborted);
  });
});
