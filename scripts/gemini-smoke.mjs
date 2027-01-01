// Run only as documented inside a network-disabled, credential-free container.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { runAdapter } from '../dist/runner/adapter.js';
import { manifest } from '../dist/runner/config.js';
import { adapterJob } from '../dist/shared/protocol.js';

assert.ok(Object.values(networkInterfaces()).flat().every(item => item.internal), 'Require Docker --network none');
const workspace = '/tmp/project';
await mkdir(workspace);
await mkdir(workspace + '/.gemini');
await writeFile(workspace + '/.gemini/settings.json', '{this project config must never be parsed}');
await writeFile(workspace + '/.env', 'GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3');
await writeFile(workspace + '/input.txt', 'offline read evidence');
const job = adapterJob.parse({
  version: 1, attempt: 1, label: 'Inspect', mode: 'investigate', id: randomUUID(), workspace,
  adapter: 'fixture', project: { id: randomUUID(), name: 'Example', branch: 'main', repository: 'local',
    generation: 1, objective: 'Check example', constraints: '', base: 'a'.repeat(40) },
  input: {},
});
const findings = { summary: 'Fixture', findings: ['Inspected input'] };
const changes = { summary: 'Wrote output', checks: [] };
const read = { functionCall: { name: 'read_file', args: { file_path: workspace + '/input.txt' } } };
const write = { functionCall: { name: 'write_file', args: { file_path: workspace + '/output.txt', content: 'written' } } };
const replies = [read, { text: JSON.stringify(findings) }, write, { text: JSON.stringify(changes) }, read];
const calls = [];
const server = createServer(async (req, res) => {
  if (!req.url.includes('streamGenerateContent')) return res.writeHead(404).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const part = replies[calls.length];
  if (!part) return res.writeHead(400).end();
  calls.push({ tools: body.tools.flatMap(t => t.functionDeclarations.map(f => f.name)).sort(),
    read: raw.includes('offline read evidence'), objective: raw.includes('Check example') });
  const msg = {
    candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 32, totalTokenCount: 152 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + JSON.stringify(msg) + '\n\n');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  // Install only a test entry point. Never pass an endpoint override through the production adapter.
  await writeFile('/tmp/offline.mjs', [
    'process.env.GOOGLE_GEMINI_BASE_URL = "http://127.0.0.1:' + server.address().port + '";',
    'await import("/test/node_modules/@google/gemini-cli/bundle/gemini.js");',
  ].join('\n'));
  process.env.SWARM_GEMINI_CLI_JS = '/tmp/offline.mjs';
  process.env.SWARM_GEMINI_API_KEY = 'fixture-only';
  const events = [];
  function run(mode, maxTurns = 4) {
    const adapter = { name: 'fixture', builtin: 'gemini', model: 'gemini-2.5-flash', maxTurns };
    return runAdapter(adapter, { ...job, mode, expectedManifest: manifest(adapter) },
      AbortSignal.timeout(60000), message => events.push(message));
  }
  assert.deepEqual(await run('investigate'), findings);
  assert.ok(calls[1].read);
  assert.deepEqual(await run('implement'), changes);
  assert.equal(await readFile(workspace + '/output.txt', 'utf8'), 'written');
  await assert.rejects(run('investigate', 1), /turn limit/);
  assert.equal(calls.length, 5);
  for (const [index, { tools, objective }] of calls.entries()) {
    assert.ok(objective);
    const expected = ['glob', 'grep_search', 'list_directory', 'read_file'];
    if (index === 2 || index === 3) expected.push('replace', 'write_file');
    assert.deepEqual(tools, expected);
  }
  assert.equal(events.filter(msg => msg === 'Gemini CLI reported 304 tokens').length, 2);
  assert.equal((await readdir('/tmp')).filter(name => name.startsWith('swarm-gemini-')).length, 0);
  console.log('Gemini CLI read, write, policy, usage, turn cap and cleanup checks passed');
} finally {
  server.closeAllConnections();
  server.close();
}
