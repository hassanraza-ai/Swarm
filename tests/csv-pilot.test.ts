import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { execute } from '../src/runner/process.js';

const pilot = resolve('examples/csv-pilot');
test('the CSV pilot produces a checked local branch, keeps the starter intact and refuses reuse', { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarm-csv-'));
  const destination = join(root, 'pilot');
  const run = () => execute(process.execPath, [join(pilot, 'rehearse.mjs'), destination], { signal: AbortSignal.timeout(75000) });
  const verify = (cwd: string) => execute(process.execPath, ['verify.cjs'], { cwd });
  try {
    assert.notEqual((await verify(join(pilot, 'starter'))).code, 0);
    const result = await run();
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /inspect → delegate → delegate → investigate → investigate → investigate → draft → critique → revise → implement → review → deliver/);
    const output = join(destination, 'delivered');
    assert.equal((await verify(output)).code, 0);
    const contents = await readFile(join(output, 'export.js'));
    assert.notEqual((await run()).code, 0);
    assert.deepEqual(await readFile(join(output, 'export.js')), contents);
    assert.notEqual((await verify(join(pilot, 'starter'))).code, 0);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test('the pilot reviewer rejects changes and never executes unknown submissions or changed checks', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'csv-review-'));
  try {
    await cp(join(pilot, 'starter'), workspace, { recursive: true });
    const title = 'Add CSV export to the reports page';
    const review = () => execute(process.execPath, [join(pilot, 'adapter.mjs')], {
      cwd: workspace, input: JSON.stringify({ workspace, version: 1, project: { objective: title }, mode: 'review',
        input: { task: { id: 'export', title }, decisions: [
          { question: 'Which report columns should the export include?', answer: 'Visible columns only' },
        ] } }),
    });
    const target = join(workspace, 'export.js');
    const marker = join(workspace, 'ran.txt');
    const unknown = "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'ran')";
    await writeFile(target, unknown);
    const result = await review();
    assert.equal(result.code, 0, result.stderr);
    const { criteria } = JSON.parse(result.stdout).result;
    assert.deepEqual(criteria.map((c: { passed: boolean }) => c.passed), [false, false]);
    assert.equal(await readFile(target, 'utf8'), unknown);
    await writeFile(target, await readFile(join(pilot, 'solution.js')));
    await writeFile(join(workspace, 'verify.cjs'), unknown);
    assert.notEqual((await review()).code, 0);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
  } finally { await rm(workspace, { recursive: true, force: true, maxRetries: 3 }); }
});

test('pilot setup limits publishing to the reviewer and protects existing enrollments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'csv-config-'));
  try {
    const config = join(root, 'pilot file.json');
    const setup = (role: string, server: string, file = config) =>
      execute(process.execPath, [join(pilot, 'configure.mjs'), role, server, file]);
    const origin = 'https://pilot.example.test';
    for (const value of ['http://public.test', origin + '/?code=private-data', 'https://private-data@pilot.example.test']) {
      const bad = await setup('builder', value);
      assert.notEqual(bad.code, 0);
      assert.doesNotMatch(bad.stdout + bad.stderr, /private-data/);
    }
    assert.notEqual((await setup('manager', origin)).code, 0);
    assert.equal((await setup('builder', origin)).code, 0);
    assert.notEqual((await setup('reviewer', origin)).code, 0);
    const builder = JSON.parse(await readFile(config, 'utf8'));
    assert.equal(builder.publisher, false);
    assert.equal(builder.adapters.length, 1);
    assert.equal(builder.adapters[0].name, 'csv-builder');
    assert.ok(!builder.adapters[0].modes.includes('review'));
    const orphan = config + '.other';
    await writeFile(orphan + '.credentials.json', 'private-data');
    assert.notEqual((await setup('reviewer', origin, orphan)).code, 0);
    assert.equal(await readFile(orphan + '.credentials.json', 'utf8'), 'private-data');
    const second = config + '.second';
    assert.equal((await setup('reviewer', origin, second)).code, 0);
    const reviewer = JSON.parse(await readFile(second, 'utf8'));
    assert.equal(reviewer.publisher, true);
    assert.deepEqual(reviewer.adapters[0].modes, ['review']);
    assert.notEqual(builder.workRoot, reviewer.workRoot);
    const third = config + '.third';
    assert.equal((await setup('review-only', origin, third)).code, 0);
    const restricted = JSON.parse(await readFile(third, 'utf8'));
    assert.equal(restricted.publisher, false);
    assert.deepEqual(restricted.adapters, reviewer.adapters);
    assert.notEqual(restricted.name, reviewer.name);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});
