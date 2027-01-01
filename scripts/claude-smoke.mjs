// Run inside the network-disabled disposable container in docs/adapter.md only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { runAdapter } from '../dist/runner/adapter.js';
import { manifest } from '../dist/runner/config.js';
import { adapterJob } from '../dist/shared/protocol.js';

assert.ok(Object.values(networkInterfaces()).flat().every(iface => iface.internal), 'Require Docker --network none');
const workspace = '/tmp/workspace';
await mkdir(workspace);
const path = workspace + '/hello.txt';
const adapter = { name: 'fixture', builtin: 'claude', maxBudgetUsd: 1 };
const job = adapterJob.parse({
  version: 1, attempt: 1, mode: 'investigate', label: 'Inspect', id: randomUUID(), workspace,
  adapter: adapter.name, expectedManifest: manifest(adapter),
  project: { id: randomUUID(), name: 'Example', branch: 'main', repository: 'local', generation: 1,
    objective: 'Check example', constraints: '', base: 'a'.repeat(40) },
  input: {},
});
let step = 0;
const findings = { summary: 'Local fixture', findings: ['Inspect hello.txt'] };
const changes = { summary: 'Added hello.txt', checks: [] };
const tools = [];
const server = createServer(async (req, res) => {
  if (!req.url.startsWith('/v1/messages')) return res.writeHead(404).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  tools.push(body.tools.map(tool => tool.name));
  step++;
  if (step > 3) return res.writeHead(400).end();
  const usage = { input_tokens: 30, output_tokens: 45 };
  const message = { type: 'message', id: 'msg_' + step, model: body.model, role: 'assistant',
    content: [], stop_reason: null, stop_sequence: null, usage };
  const content = { type: 'tool_use', id: 'toolu_' + step, name: step === 2 ? 'Write' : 'StructuredOutput', input: {} };
  const input = step === 1 ? findings : step === 2 ? { file_path: path, content: 'hello' } : changes;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = data => res.write('event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  send({ type: 'message_start', message });
  send({ type: 'content_block_start', index: 0, content_block: content });
  send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  send({ type: 'content_block_stop', index: 0 });
  send({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage });
  send({ type: 'message_stop' });
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + server.address().port;
process.env.ANTHROPIC_API_KEY = 'fixture-only';
process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
try {
  const progress = [];
  const run = mode => runAdapter(adapter, { ...job, mode }, AbortSignal.timeout(30000), msg => progress.push(msg));
  assert.deepEqual(await run('investigate'), findings);
  assert.deepEqual(await run('implement'), changes);
  assert.equal(await readFile(path, 'utf8'), 'hello');
  assert.equal(step, 3);
  assert.equal(progress.filter(msg => msg.startsWith('Claude Code estimated USD')).length, 2);
  for (const [index, names] of tools.entries()) {
    assert.equal(names.includes('Write'), index > 0);
    assert.equal(names.includes('Edit'), index > 0);
    assert.ok(names.includes('Read') && names.includes('StructuredOutput'));
    assert.ok(!names.some(name => /Bash|PowerShell|WebFetch|mcp__/.test(name)));
  }
  console.log('Claude Code read and write smoke passed using loopback fixtures');
} finally {
  server.closeAllConnections();
  server.close();
}
