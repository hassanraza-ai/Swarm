// Drive a single disposable local project with the real scheduler, Git runner
// and a deterministic adapter. Never connect a server or publish a remote ref.
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalStore, localRunnerId } from '../../dist/server/local-store.js';
import { hire } from '../../dist/server/employees.js';
import { answer, approve, complete, identifyRunner, leasedJob } from '../../dist/server/workflow.js';
import { configSchema, registration } from '../../dist/runner/config.js';
import { checked, execute } from '../../dist/runner/process.js';
import { perform } from '../../dist/runner/git.js';

const here = dirname(fileURLToPath(import.meta.url));
const objective = 'Add CSV export to the reports page';
const files = ['export.js', 'index.html', 'verify.cjs'];
const processAdapter = { command: process.execPath, args: [join(here, 'adapter.mjs')] };
const builder = { runnerId: localRunnerId, adapter: 'csv-builder' };
const reviewer = { runnerId: localRunnerId, adapter: 'csv-review' };

async function rehearse(root) {
  await mkdir(root, { mode: 0o700 });
  const config = configSchema.parse({
    server: 'http://127.0.0.1:8080', name: 'Pilot', publisher: true, workRoot: join(root, 'work'),
    adapters: [
      { ...processAdapter, name: builder.adapter, modes: ['delegate', 'investigate', 'draft', 'critique', 'revise', 'implement'] },
      { ...processAdapter, name: reviewer.adapter, modes: ['review'] },
    ],
  });
  const store = await LocalStore.open(join(root, 'home'));
  try {
    const token = await store.setLocalRunner(registration(config));
    const employ = (name, title) => store.transaction('catalog', db => hire(db, { name, title, managerId: null }));
    const dev = await employ('Alex', 'Developer');
    const qa = await employ('Quinn', 'Reviewer');
    const project = await store.createProject({
      name: 'Reports pilot', repository: 'local', branch: 'main', objective, constraints: '',
      runnerIds: [localRunnerId], lead: builder, publisherId: localRunnerId, limits: { attempts: 16, minutes: 2 },
    });
    const directory = (await store.detail(project)).project.packagePath;
    const cwd = join(directory, 'repository');
    const git = args => checked('git', ['-c', 'core.hooksPath=' + join(root, 'no-hooks'), ...args], 'Pilot Git', { cwd });
    // Seed only this new local package using its initial commit identity.
    for (const name of files) await copyFile(join(here, 'starter', name), join(cwd, name));
    await git(['add', '--', ...files]);
    const name = await git(['log', '-1', '--format=%an']);
    const email = await git(['log', '-1', '--format=%ae']);
    await git(['-c', 'user.name=' + name, '-c', 'user.email=' + email, '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Seed disposable reports page']);
    const original = await git(['rev-parse', 'main']);
    const run = work => store.transaction({ project }, work);
    const stages = [];
    for (let step = 0; step < 16; step++) {
      const { project: state, revisions } = await store.detail(project);
      if (state.phase === 'delivered') break;
      if (state.questionJob) {
        assert.equal(state.question.prompt, 'Which report columns should the export include?');
        await run(db => answer(db, project, state.questionJob, 'Visible columns only'));
      }
      if (state.phase === 'review') {
        const revision = revisions[0];
        assert.deepEqual(revision.plan.checks, [{ executable: 'node', args: ['verify.cjs'] }]);
        assert.equal(revision.plan.tasks.length, 1);
        assert.equal(revision.plan.tasks[0].id, 'export');
        await run(db => approve(db, project, revision.id, [{ roleId: 'developer', employeeId: dev.id }],
          undefined, { ...reviewer, employeeId: qa.id }));
      }
      const claim = await store.claim(token);
      assert.ok(claim, 'No available assignment in ' + state.phase);
      const { job, lease } = claim;
      assert.equal(job.project.repository, 'local');
      assert.equal(job.project.localRepository, cwd);
      const result = await perform(job, config, {
        signal: AbortSignal.timeout(30000), progress: () => {},
        confirmLease: async () => {
          await run(async db => leasedJob(db, await identifyRunner(db, token), job.id, lease));
        },
      });
      if (job.mode === 'review') {
        assert.equal(job.input.employee.id, qa.id);
        assert.equal(result.sha, job.input.submission.sha);
        assert.ok(result.criteria.length === 2 && result.criteria.every(c => c.passed));
      }
      if (job.mode === 'implement') assert.equal(job.input.employee.id, dev.id);
      await run(async db => complete(db, await identifyRunner(db, token), job.id, lease, { ok: true, result }));
      stages.push(job.mode);
    }
    const { project: state } = await store.detail(project);
    assert.equal(state.phase, 'delivered');
    assert.deepEqual(stages.slice(-3), ['implement', 'review', 'deliver']);
    assert.equal(state.decisions.length, 1);
    assert.equal(state.delivery.url, null);
    assert.deepEqual(state.delivery.checks, ['node verify.cjs']);
    const sha = await git(['rev-parse', state.delivery.branch]);
    assert.equal(sha, state.delivery.sha);
    assert.equal(await git(['rev-parse', 'main']), original);
    assert.equal(await git(['diff', '--name-only', original, sha]), 'export.js');
    const output = join(root, 'delivered');
    await mkdir(output);
    for (const file of files) {
      const blob = await execute('git', ['show', sha + ':' + file], { cwd });
      assert.equal(blob.code, 0);
      await writeFile(join(output, file), blob.stdout);
    }
    assert.equal((await readFile(join(output, 'export.js'), 'utf8')).replaceAll('\r\n', '\n'),
      (await readFile(join(here, 'solution.js'), 'utf8')).replaceAll('\r\n', '\n'));
    console.log('Offline pilot passed · ' + stages.join(' → '));
    console.log('Local branch ' + state.delivery.branch + ' · ' + sha);
    console.log('Open ' + join(output, 'index.html'));
    console.log('Closed project ' + directory);
  } finally { await store.stop(); }
}

if (process.argv.length !== 3) throw Error('Provide a new directory for this offline rehearsal.');
await rehearse(resolve(process.argv[2]));
