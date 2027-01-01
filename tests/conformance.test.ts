import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { checkAdapter } from '../src/runner/conformance.js';
import { execute } from '../src/runner/process.js';

const marker = 'private-fixture-text';
const script = `
  const fs = require('node:fs');
  const job = JSON.parse(fs.readFileSync(0, 'utf8'));
  const emit = event => console.log(JSON.stringify(event));
  const result = payload => emit({ type: 'result', result: payload });
  console.error('${marker}');
  emit({ type: 'progress', message: '${marker}' });
  if (job.townHall || process.env.SWARM_TEST_SECRET || process.env.SAMPLE_API_KEY ||
      process.env.GH_TOKEN || fs.realpathSync(job.workspace) !== fs.realpathSync(process.cwd())) process.exit(8);
`;

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'swarm-conformance-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(root, marker + '.json');
  const config = async (adapters: unknown[]) => writeFile(path,
    JSON.stringify({ server: 'http://127.0.0.1:1', name: 'Sample', adapters }));
  const custom = (modes: string[], program: string) =>
    ({ name: 'custom', command: process.execPath, args: ['-e', script + program, marker], modes });
  const run = async (...args: string[]) => {
    const command = await execute(process.execPath,
      [resolve('dist/runner/index.js'), 'check-adapter', path, ...args], {
        cwd: root, signal: AbortSignal.timeout(60000),
        env: { ...process.env, SWARM_TEST_SECRET: marker, SAMPLE_API_KEY: marker, GH_TOKEN: marker },
      });
    assert.ok(!command.stdout.includes(marker) && !command.stderr.includes(marker));
    assert.ok(!existsSync(path + '.credentials.json'));
    assert.ok(!existsSync(join(root, 'work')));
    return command;
  };
  return { root, path, config, custom, run };
}

test('runner checks the offline reference and an explicit process without pairing, forwarding credentials or retaining files', async t => {
  const { root, config, custom, run } = await fixture(t);
  const log = join(root, 'samples.txt');
  await config([{ name: 'sample', builtin: 'reference' }, custom(['implement', 'review'], `
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([job.workspace, process.env.HOME]) + '\\n');
    const path = 'swarm-demo/dispatch.txt';
    if (job.mode === 'implement') {
      fs.writeFileSync(path, 'Swarm demonstration · Dispatch\\n');
      result({summary: '${marker}', checks: []});
    } else {
      result({criteria: [{passed: fs.readFileSync(path, 'utf8').startsWith('Swarm demonstration · Dispatch'), evidence: '${marker}'}]});
    }
  `)]);
  const reference = await run('sample');
  assert.equal(reference.code, 0, reference.stderr);
  assert.equal(reference.stdout.trim().split('\n').length, 8);
  assert.ok(!existsSync(log));
  const processCheck = await run('custom');
  assert.equal(processCheck.code, 0, processCheck.stderr);
  assert.deepEqual(processCheck.stdout.trim().split(/\r?\n/), [
    'PASS implement', 'PASS review valid submission', 'PASS review incorrect submission',
  ]);
  const paths = (await readFile(log, 'utf8')).trim().split('\n').flatMap(line => JSON.parse(line) as string[]);
  assert.equal(new Set(paths).size, 6);
  for (const path of paths) assert.ok(!existsSync(path));
});

test('runner rejects ambiguous selection, malformed configs and built-in provider launches', async t => {
  const { path, config, run, custom } = await fixture(t);
  await writeFile(path, '{bad ' + marker);
  assert.equal((await run('custom')).code, 1);
  await config([{ name: 'paid', builtin: 'codex' }]);
  for (const args of [[], ['paid'], ['missing'], ['paid', 'extra']]) assert.equal((await run(...args)).code, 1);
  const item = custom(['investigate'], 'result({summary:"OK", findings:[]})');
  await config([item, item]);
  assert.equal((await run('custom')).code, 1);
  await config([{ ...item, modes: ['investigate', 'investigate'] }]);
  assert.equal((await run('custom')).code, 1);
});

test('runner catches invalid events, read-only writes, invalid plans and rubber-stamped reviews', async t => {
  const { config, custom, run } = await fixture(t);
  for (const [mode, program, problem] of [
    ['investigate', 'console.log("invalid")', 'protocol'],
    ['critique', 'result({ summary:"OK", findings:[] }); result({})', 'protocol'],
    ['delegate', 'result({investigations:[],question:null})', 'incomplete'],
    ['draft', 'result({plan:null,question:null})', 'incomplete'],
    ['revise', 'job.input.plan.tasks[0].dependsOn=["dispatch"];result({plan:job.input.plan,question:null})', 'incomplete'],
    ['revise', 'job.input.plan.roles[0].agent.adapter="unknown";result({plan:job.input.plan,question:null})', 'incomplete'],
    ['investigate', 'fs.writeFileSync("extra","x"); result({summary:"OK", findings:[]})', 'read-only'],
    ['implement', 'result({summary:"done", checks:[]})', 'expected only'],
    ['review', 'result({criteria:[{passed:true,evidence:"OK"}]})', 'review incorrect submission'],
    ['review', 'fs.appendFileSync("swarm-demo/dispatch.txt"," ");result({criteria:[{passed:true,evidence:"OK"}]})', 'read-only'],
  ]) {
    await config([custom([mode], program)]);
    const response = await run('custom');
    assert.equal(response.code, 1, mode);
    assert.ok(response.stderr.includes(problem), response.stderr);
  }
});

test('cancelling a running adapter stops the sample and removes its workspace', async t => {
  const { root, path, config, custom } = await fixture(t);
  const ready = join(root, 'started');
  await config([custom(['investigate'], `
    fs.writeFileSync(${JSON.stringify(ready)}, job.workspace);
    setInterval(() => {}, 1000);
  `)]);
  const stop = new AbortController();
  const check = assert.rejects(checkAdapter(path, 'custom', stop.signal), /FAIL investigate · cancelled/);
  for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(50);
  stop.abort();
  await check;
  const workspace = await readFile(ready, 'utf8');
  assert.ok(workspace && !existsSync(workspace));
});
