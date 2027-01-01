// Run in a network-disabled container with the OpenCode binary as documented in docs/adapter.md.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { runAdapter } from '../dist/runner/adapter.js';
import { measurement } from '../dist/shared/metering.js';
import { manifest } from '../dist/runner/config.js';
import { adapterJob } from '../dist/shared/protocol.js';

assert.ok(Object.values(networkInterfaces()).flat().every(item => item.internal), 'Use a loopback-only test container');
const workspace = '/tmp/project';
await mkdir(workspace);
await writeFile(workspace + '/run.log', 'Export test failed. Expected two rows, received three rows.');
await writeFile(workspace + '/opencode.json', '{invalid project settings}');
await writeFile(workspace + '/AGENTS.md', 'fixture-project-override');
process.env.SWARM_OPENCODE_BIN = '/opt/oc/opencode';
const events = [], reports = [];
function run(port, mode, maxRequests, signal = AbortSignal.timeout(90000)) {
  const adapter = { name: 'researcher', builtin: 'opencode', model: 'test', maxRequests, port };
  const job = adapterJob.parse({
    id: randomUUID(), version: 1, attempt: 1, mode, adapter: adapter.name, workspace,
    expectedManifest: manifest(adapter), label: 'Check failing test',
    project: { id: randomUUID(), name: 'Reports', branch: 'main', generation: 1, base: 'c'.repeat(40),
      repository: 'local', objective: 'Explain the failure in run.log. The export test expected two rows but received three rows.',
      constraints: 'Use the provided evidence.' },
    input: mode === 'investigate' ? { focus: { focus: 'verification',
      brief: 'Which test failed and what did it measure? Respond with a JSON object containing summary (string) and findings (array of strings).' } } : {},
  });
  return runAdapter(adapter, job, signal, (msg, usage) => {
    events.push(msg);
    if (usage) reports.push(measurement.parse(usage));
  });
}

if (process.argv.includes('--inference')) {
  // A separate, explicit test against an actual model server sharing this isolated network namespace.
  const answer = await run(8080, 'investigate', 4).catch(error => {
    console.log('Measurements from the failed attempt', reports);
    throw error;
  });
  assert.match(JSON.stringify(answer), /export|rows/i);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].provider, 'opencode');
  assert.ok(reports[0].requests <= 4);
  console.log(answer, reports);
} else {
  const evidence = { summary: 'Read log', findings: ['Export row count'] };
  const changes = { summary: 'Created file', checks: [] };
  const calls = [];
  const cancellation = new AbortController();
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, undefined);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    assert.equal(data.model, 'test');
    assert.ok(!raw.includes('fixture-project-override'));
    calls.push(data.tools?.map(t => t.function.name).sort());
    const step = calls.length;
    if (step === 6) {
      cancellation.abort(new Error('Cancelled during inference'));
      return;
    }
    const tool = step === 1 || step === 5 ? 'read' : step === 3 ? 'write' : null;
    const args = tool === 'read' ? { filePath: workspace + '/run.log' } :
      { filePath: workspace + '/created.txt', content: 'new file' };
    const delta = tool ? { role: 'assistant', tool_calls: [{ id: 'call_' + step, type: 'function', index: 0,
      function: { name: tool, arguments: JSON.stringify(args) } }] } :
      { role: 'assistant', content: step === 7 ? 'incomplete' : JSON.stringify(step === 2 ? evidence : changes) };
    if (step === 2) assert.ok(raw.includes('Export test failed.'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, reason, usage) => res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-' + step, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
      model: 'test', choices: [{ index: 0, delta, finish_reason: reason }], usage,
    }) + '\n\n');
    send(delta, null);
    send({}, tool ? 'tool_calls' : 'stop', { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220 });
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  try {
    assert.deepEqual(await run(port, 'investigate', 4), evidence);
    assert.deepEqual(await run(port, 'implement', 4), changes);
    assert.equal((await readFile(workspace + '/created.txt', 'utf8')).trim(), 'new file');
    await assert.rejects(run(port, 'investigate', 1), /model request limit/);
    assert.equal(calls.length, 5);
    await assert.rejects(run(port, 'investigate', 4, cancellation.signal), /Cancelled during inference/);
    assert.equal(calls.length, 6);
    assert.equal(reports.length, 3); // Two successes, one capped run and no report for cancellation.
    await assert.rejects(run(port, 'investigate', 4), /incomplete or invalid/);
    assert.equal(calls.length, 7);
    calls.forEach((names, index) => assert.deepEqual(names, index === 2 || index === 3 ?
      ['edit', 'glob', 'grep', 'read', 'write'] : ['glob', 'grep', 'read']));
    assert.deepEqual(reports, [
      ...Array(2).fill({ provider: 'opencode', requests: 2, tokens: 440 }),
      ...Array(2).fill({ provider: 'opencode', requests: 1 }),
    ]);
    assert.equal(events.filter(text => text.includes('440 tokens')).length, 2);
    assert.equal((await readdir('/tmp')).filter(name => name.startsWith('swarm-opencode-')).length, 0);
    console.log('OpenCode read, write, token, permissions, request cap, cancellation and cleanup checks passed');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
