import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { projectSetup, type Plan } from '../src/shared/protocol.js';
import { orderedTasks } from '../src/server/workflow.js';
import { execute } from '../src/runner/process.js';
import { token } from '../src/server/workflow.js';

test('rejects unsafe target references and repositories', () => {
  const runnerId = randomUUID();
  const setup = { name: 'Example', repository: 'https://github.com/example/example', branch: 'main',
    objective: 'Exercise inputs', constraints: '', runnerIds: [runnerId], lead: { runnerId, adapter: 'reference' }, publisherId: runnerId };
  assert.ok(projectSetup.safeParse(setup).success);
  for (const branch of ['-a', 'foo//bar', 'foo/..', 'foo.lock/bar', 'foo@{bar', 'a:b']) {
    assert.equal(projectSetup.safeParse({ ...setup, branch }).success, false, branch);
  }
  assert.equal(projectSetup.safeParse({ ...setup, repository: 'https://github.com@other.example/x/y' }).success, false);
});

test('orders tasks by dependencies and rejects cycles, unknown dependencies, and duplicate IDs', () => {
  const task = (id: string, dependsOn: string[]) => ({ id, dependsOn, role: 'writer', title: id,
    instructions: id, acceptance: ['complete'] });
  const plan: Plan = { summary: 'Test plan', teams: [], roles: [], checks: [], tasks: [task('second', ['first']), task('first', [])] };
  assert.deepEqual(orderedTasks(plan).map(task => task.id), ['first', 'second']);
  assert.throws(() => orderedTasks({ ...plan, tasks: [task('first', ['second']), task('second', ['first'])] }), /cycle/);
  assert.throws(() => orderedTasks({ ...plan, tasks: [task('first', ['missing'])] }), /unknown dependency/);
  assert.throws(() => orderedTasks({ ...plan, tasks: [task('first', []), task('first', [])] }), /unique/);
});

test('runner CLI initializes, enrolls, and invokes the reference adapter', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'swarm-cli-'));
  const enrollCode = token();
  const registration = { id: randomUUID(), token: token() };
  let enrollment: unknown;
  const server = createServer((request, response) => {
    void (async () => {
      let input = '';
      for await (const chunk of request.setEncoding('utf8')) input += chunk;
      enrollment = JSON.parse(input);
      response.writeHead(request.url === '/api/v1/runner/enroll' ? 201 : 404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(registration));
    })();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  try {
    const cli = fileURLToPath(new URL('../dist/runner/index.js', import.meta.url));
    const configPath = join(tmp, 'runner.json');
    const initialized = await execute(process.execPath, [cli, 'init', configPath, origin, '--reference']);
    assert.equal(initialized.code, 0, initialized.stderr);
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    assert.equal(config.adapters[0].builtin, 'reference');
    assert.equal(config.slots, 1);
    const enrolled = await execute(process.execPath, [cli, 'enroll', configPath], { input: enrollCode + '\n' });
    assert.equal(enrolled.code, 0, enrolled.stderr);
    assert.deepEqual(enrollment, {
      code: enrollCode,
      registration: { timed: true, name: config.name, slots: 1, publisher: false,
        adapters: [{ name: 'reference', manifest: {
          version: 1, provider: 'reference', start: 'process', prompt: 'stdin', cancellation: 'process-tree',
          stream: 'status', resume: false, structured: true, permissions: 'trusted-process',
          discussion: 'snapshot', artifacts: 'worktree', usage: 'offline',
        }, modes: ['delegate', 'investigate', 'draft', 'critique', 'revise', 'implement', 'review'] }] },
    });
    assert.deepEqual(JSON.parse(await readFile(configPath + '.credentials.json', 'utf8')), { ...registration, server: origin });
    const { runAdapter } = await import(new URL('../dist/runner/adapter.js', import.meta.url).href) as typeof import('../src/runner/adapter.js');
    const result = await runAdapter(config.adapters[0], {
      id: randomUUID(), version: 1, attempt: 1, label: 'Planning', adapter: 'reference', mode: 'delegate', workspace: tmp,
      project: { id: randomUUID(), name: 'Test', repository: 'https://github.com/example/test', objective: 'Test',
        constraints: '', branch: 'main', generation: 1, base: null },
      input: { evidence: [], decisions: [], roster: [], commits: [] },
    }, new AbortController().signal, () => {});
    assert.ok('question' in result && result.question);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(tmp, { recursive: true, force: true });
  }
});

test('cancellation terminates an adapter and its child process', { timeout: 15_000 }, async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'swarm-cancel-'));
  try {
    const script = join(tmp, 'process.cjs'), tick = join(tmp, 'tick');
    await writeFile(script, [
      "const {spawn}=require('node:child_process');",
      "const child=spawn(process.execPath,['-e',process.argv[1],process.argv[2]],{stdio:['ignore','pipe','ignore']});",
      "child.stdout.once('data',()=>console.log('ready'));",
      'setInterval(()=>{},100);',
    ].join('\n'));
    const child = "const fs=require('node:fs'); setInterval(()=>fs.appendFileSync(process.argv[1],'x'),20); console.log('child');";
    const controller = new AbortController();
    const active = execute(process.execPath, ['-e', await readFile(script, 'utf8'), child, tick], {
      signal: controller.signal, onStdout: () => controller.abort(new Error('cancelled')),
    });
    await assert.rejects(active, /cancelled/);
    await delay(200);
    const first = await readFile(tick, 'utf8').catch(() => '');
    await delay(200);
    assert.equal(await readFile(tick, 'utf8').catch(() => ''), first);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
