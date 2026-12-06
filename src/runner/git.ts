import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { adapterJob, completionSchemas, sha, type Commit, type RunnerJob } from '../shared/protocol.js';
import { runAdapter } from './adapter.js';
import type { Config } from './config.js';
import { checked, commandError, execute, isolatedEnvironment } from './process.js';

interface RunOptions {
  signal: AbortSignal;
  confirmLease: () => Promise<void>;
  progress: (message: string) => void;
}

export async function perform(job: RunnerJob, config: Config, options: RunOptions) {
  const { project, input } = job;
  const { signal, progress, confirmLease } = options;
  const repository = project.repository.replace(/\.git$/, '');
  const target = 'refs/heads/' + project.branch;
  const prefix = 'swarm/' + project.id + '/' + project.generation;
  const githubSlug = repository.slice('https://github.com/'.length);
  const transport = { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };
  const opts = { signal, env: transport };
  await mkdir(config.workRoot, { recursive: true });
  const directory = await mkdtemp(join(config.workRoot, 'job-'));
  const mirror = join(directory, 'repo.git');
  const workspace = join(directory, 'worktree');
  const git = (args: string[], label: string, cwd = mirror) =>
    checked('git', ['-c', 'core.hooksPath=' + join(directory, 'hooks'), ...args], label, { ...opts, cwd });
  const gh = (args: string[], label: string, input?: string) =>
    checked('gh', args, label, { ...opts, cwd: workspace, input });
  const fetch = async (ref: string) => {
    await git(['fetch', '--no-tags', 'origin', ref], 'Fetch ' + ref);
    return sha.parse(await git(['rev-parse', 'FETCH_HEAD^{commit}'], 'Resolve fetched commit'));
  };
  const work = (args: string[], label: string) => git(args, label, workspace);
  const apply = async (commits: Commit[]) => {
    for (const commit of commits) {
      const revision = await fetch('refs/heads/' + commit.ref);
      if (revision !== commit.sha) throw new Error('Dependency branch changed for ' + commit.task);
      const picked = await execute('git', [
        '-c', 'core.hooksPath=' + join(directory, 'hooks'), '-c', 'user.name=Swarm',
        '-c', 'user.email=swarm@users.noreply.github.com', '-c', 'commit.gpgsign=false',
        'cherry-pick', '--keep-redundant-commits', commit.sha,
      ], { ...opts, cwd: workspace });
      if (picked.code !== 0) throw commandError('Integrate ' + commit.task + ' (inspect for conflicts)', picked);
    }
  };

  try {
    await checked('git', ['init', '--bare', mirror], 'Initialize isolated repository', opts);
    await git(['remote', 'add', 'origin', repository + '.git'], 'Configure GitHub repository');
    const latest = await fetch(target);
    if (job.mode === 'inspect') return { sha: latest };
    const base = job.mode === 'deliver' ? latest : project.base;
    if (!base) throw new Error('Project has no pinned planning revision');
    if (base !== latest) {
      const present = await execute('git', ['cat-file', '-e', base + '^{commit}'], { ...opts, cwd: mirror });
      if (present.code !== 0) await fetch(base);
    }
    await git(['worktree', 'add', '--detach', workspace, base], 'Create isolated worktree');
    if (job.mode === 'deliver') {
      if (!config.publisher) throw new Error('Enable publishing on the designated runner');
      const plan = input.plan;
      if (!plan) throw new Error('Delivery requires an approved plan');
      const head = prefix + '/integration';
      const destination = 'refs/heads/' + head;
      const proof = /<!-- swarm-verification: ([a-f0-9]{40}) ([a-f0-9]{40}) -->/;
      const prSchema = z.array(z.object({ url: z.url(), headRefOid: sha, body: z.string(), isCrossRepository: z.boolean() }));
      const list = () => gh(['pr', 'list', '--repo', githubSlug, '--head', head, '--base', project.branch,
        '--state', 'all', '--json', 'url,headRefOid,body,isCrossRepository'], 'Look up existing pull request');
      const checkNames = plan.checks.map(check => [check.executable, ...check.args].join(' ').slice(0, 100).trim());
      await confirmLease();
      const existing = prSchema.parse(JSON.parse(await list())).find(pr => !pr.isCrossRepository);
      if (existing) {
        const verified = proof.exec(existing.body);
        if (verified?.[1] !== existing.headRefOid) throw new Error('Existing pull request has no matching Swarm verification record');
        return completionSchemas.deliver.parse({ url: existing.url, sha: verified[1], base: verified[2], checks: checkNames });
      }

      let candidate = base;
      for (let pass = 0; pass < 3; pass++) {
        await work(['reset', '--hard', candidate], 'Reset integration worktree');
        await work(['clean', '-ffdx'], 'Clean integration worktree');
        await apply(input.commits);
        const integrated = sha.parse(await work(['rev-parse', 'HEAD'], 'Resolve integration commit'));
        for (const [index, check] of plan.checks.entries()) {
          progress('Running check ' + (index + 1) + ' · ' + check.executable);
          await checked(check.executable, check.args, 'Verification check ' + (index + 1), {
            cwd: workspace, signal, env: isolatedEnvironment(),
          });
        }
        const dirty = await work(['status', '--porcelain', '--untracked-files=no'], 'Check tracked verification changes');
        if (dirty || integrated !== await work(['rev-parse', 'HEAD'], 'Confirm verified commit')) {
          throw new Error('Verification changed tracked files or the integration commit');
        }
        const afterChecks = await fetch(target);
        if (afterChecks !== candidate) {
          candidate = afterChecks;
          progress('Target moved during verification. Integrating again.');
          continue;
        }

        await confirmLease();
        const previous = await git(['ls-remote', '--heads', 'origin', destination], 'Inspect integration branch');
        const expected = previous ? sha.parse(previous.split(/\s/)[0]) : '';
        await work(['push', '--force-with-lease=' + destination + ':' + expected, 'origin', integrated + ':' + destination],
          'Publish verified integration branch');
        const beforePr = await fetch(target);
        if (beforePr !== candidate) {
          candidate = beforePr;
          progress('Target moved before publication. Integrating again.');
          continue;
        }
        await confirmLease();
        const taskSummary = input.commits.map(commit => '- ' + commit.task + ' · ' +
          commit.summary.replace(/\s+/g, ' ').slice(0, 240) + ' (' + commit.sha.slice(0, 8) + ')').join('\n');
        const body = [
          '<!-- swarm-verification: ' + integrated + ' ' + candidate + ' -->',
          '## Summary', plan.summary, '## Completed tasks', taskSummary,
          '## Verification', 'Verified commit `' + integrated + '` against target revision `' + candidate + '`.',
          checkNames.map(check => '- Passed · ' + check.replaceAll('`', '')).join('\n'),
        ].join('\n\n');
        const url = await gh(['pr', 'create', '--repo', githubSlug, '--head', head, '--base', project.branch,
          '--title', 'Swarm: ' + project.name, '--body-file', '-'], 'Open verified pull request', body);
        return { url: url.split(/\r?\n/).at(-1), sha: integrated, base: candidate, checks: checkNames };
      }
      throw new Error('Target branch kept moving during verification. Retry delivery.');
    }

    const adapter = config.adapters.find(adapter => adapter.name === job.adapter);
    if (!adapter) throw new Error('Configured adapter is missing: ' + job.adapter);
    if (job.mode === 'implement') await apply(input.commits);
    const result = await runAdapter(adapter, adapterJob.parse({ ...job, workspace }), signal, progress);
    if (job.mode !== 'implement') return result;
    const task = input.task;
    if (!task) throw new Error('Implementation job is missing a task');
    const implementation = z.object({ summary: z.string(), checks: z.array(z.string()) }).parse(result);
    await work(['add', '-A', '--'], 'Stage task files');
    await work(['-c', 'user.name=Swarm', '-c', 'user.email=swarm@users.noreply.github.com',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', task.title], 'Commit task work');
    const commit = sha.parse(await work(['rev-parse', 'HEAD'], 'Resolve task commit'));
    const ref = prefix + '/' + task.id + '/' + job.attempt;
    await confirmLease();
    await work(['push', 'origin', commit + ':refs/heads/' + ref], 'Publish task commit');
    return { ...implementation, task: task.id, ref, sha: commit };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
