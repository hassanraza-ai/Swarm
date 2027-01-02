import { projectPullRequest } from '../shared/delivery.js';
import type { Progress } from '../shared/metering.js';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { verificationLabels } from '../shared/plan-check.js';
import { adapterJob, completionSchemas, sha, type Commit, type RunnerJob, type TownHallConnection, type TownHallMessage } from '../shared/protocol.js';
import { checkTaskTree } from './task-privacy.js';
import { runAdapter } from './adapter.js';
import type { Config } from './config.js';
import { checked, commandError, execute, isolatedEnvironment } from './process.js';

const recoveryLimit = 100;
const pullRequests = z.array(z.object({
  url: z.url(), headRefName: z.string(), headRefOid: sha, baseRefName: z.string(), body: z.string(),
  isCrossRepository: z.boolean(), isDraft: z.boolean(), state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
}));

function existingDelivery(output: string, repository: string, head: string, branch: string, base: string) {
  let rows: z.infer<typeof pullRequests>;
  try { rows = pullRequests.parse(JSON.parse(output)); }
  catch { throw new Error('Invalid pull request response. Check the GitHub CLI on the publishing runner.'); }
  const matches = rows.filter(pr => !pr.isCrossRepository);
  if (rows.length >= recoveryLimit || matches.length > 1) throw new Error('Multiple pull requests may exist. Inspect the integration branch.');
  const [pr] = matches;
  if (!pr) return;
  if (!projectPullRequest(repository, pr.url) || pr.headRefName !== head) {
    throw new Error('Unexpected pull request repository or branch.');
  }
  if (pr.state !== 'OPEN') throw new Error('Recovery requires an open pull request. Inspect the integration branch.');
  if (pr.baseRefName !== branch) throw new Error('Pull request target branch changed.');
  const marker = '<!-- swarm-verification: ' + pr.headRefOid + ' ' + base + ' -->';
  if (pr.body.split(/\r?\n/, 1)[0] !== marker) throw new Error('Existing pull request has no matching Swarm verification record');
  return pr;
}

function matchesIntegration(expected: string, actual: string, count: number, base: string) {
  const trees = expected.split('\n').map(line => line.split(' ')[0]);
  const steps = actual.split('\n').map(line => line.split(' '));
  return count > 0 && steps.length === count && trees.length === count && steps.at(-1)?.[1] === base &&
    steps.every((step, i) => step.length === 2 && step[0] === trees[i]);
}

interface RunOptions {
  signal: AbortSignal;
  confirmLease: () => Promise<void>;
  progress: Progress;
  postMessage?: (message: TownHallMessage) => void;
  townHall?: TownHallConnection;
}

export async function perform(job: RunnerJob, config: Config, options: RunOptions) {
  const { project, input } = job;
  const { signal, progress, confirmLease } = options;
  const isLocal = project.repository === 'local';
  if (isLocal && (!project.localRepository || !isAbsolute(project.localRepository))) {
    throw new Error('The app must assign an absolute local repository path');
  }
  if (!isLocal && project.localRepository !== undefined) throw new Error('GitHub jobs cannot specify a local repository');
  const repository = project.localRepository ?? project.repository.replace(/\.git$/, '');
  const origin = isLocal ? (process.platform === 'win32' ? repository.replaceAll('\\', '/') : repository) : repository + '.git';
  const target = 'refs/heads/' + project.branch;
  const prefix = 'swarm/' + project.id + '/' + project.generation;
  const githubSlug = repository.slice('https://github.com/'.length);
  const transport = { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };
  const opts = { signal, env: transport };
  const cache = join(config.workRoot, 'repositories');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  // File systems may distinguish paths that differ only in case. Never reuse an
  // older case-folded cache, even if its original remote still exists.
  const mirror = join(cache, createHash('sha256').update('v2\0').update(origin).digest('hex'));
  const directory = await mkdtemp(join(config.workRoot, 'job-'));
  const workspace = join(directory, basename(directory));
  let worktreeReady = false;
  const git = (args: string[], label: string, cwd = mirror) =>
    checked('git', ['-c', 'core.hooksPath=' + join(directory, 'hooks'), ...args], label, { ...opts, cwd });
  const gh = (args: string[], label: string, input?: string) =>
    checked('gh', args, label, { ...opts, cwd: workspace, input });
  const lookup = async (ref: string) => {
    const remote = await git(['ls-remote', '--exit-code', '--refs', origin, ref], 'Look up ' + ref);
    return sha.parse(remote.split(/\s/)[0]);
  };
  const haveCommit = async (revision: string) => (await execute('git',
    ['cat-file', '-e', revision + '^{commit}'], { ...opts, cwd: mirror })).code === 0;
  const download = async (revision: string) => {
    if (await haveCommit(revision)) return;
    const result = await execute('git', ['fetch', '--no-tags', '--no-write-fetch-head', origin,
      revision + ':refs/swarm-cache/' + revision], { ...opts, cwd: mirror });
    if (result.code !== 0 && !(await haveCommit(revision))) throw commandError('Fetch commit ' + revision, result);
  };
  const work = (args: string[], label: string) => git(args, label, workspace);
  const apply = async (commits: Commit[]) => {
    for (const commit of commits) {
      const revision = await lookup('refs/heads/' + commit.ref);
      if (revision !== commit.sha) throw new Error('Dependency branch changed for ' + commit.task);
      await download(revision);
      const picked = await execute('git', [
        '-c', 'core.hooksPath=' + join(directory, 'hooks'), '-c', 'user.name=Swarm',
        '-c', 'user.email=swarm@users.noreply.github.com', '-c', 'commit.gpgsign=false',
        'cherry-pick', '--keep-redundant-commits', commit.sha,
      ], { ...opts, cwd: workspace });
      if (picked.code !== 0) throw commandError('Integrate ' + commit.task + ' (inspect for conflicts)', picked);
    }
  };

  try {
    try {
      await access(join(mirror, 'HEAD'));
    } catch {
      const seed = await mkdtemp(join(cache, 'setup-'));
      try {
        await checked('git', ['init', '--bare', seed], 'Initialize local repository cache', opts);
        await git(['remote', 'add', 'origin', origin], 'Configure repository cache', seed);
        try { await rename(seed, mirror); }
        catch (error) {
          // Another runner process may have initialized the same cache.
          try { await access(join(mirror, 'HEAD')); } catch { throw error; }
        }
      } finally { await rm(seed, { recursive: true, force: true }); }
    }
    // Worktrees expose origin to adapters. Require one matching URL and no
    // alternate push destination. Runner transfers use the assignment directly,
    // even if a later tool changes the remote while the job is in progress.
    const remote = await git(['config', '--local', '--null', '--get-regexp', '^remote\\.origin\\.(url|pushurl)$'],
      'Check cached Git remote');
    if (remote !== 'remote.origin.url\n' + origin + '\0') {
      throw new Error('Cached Git remote does not match the assigned repository');
    }
    const latest = await lookup(target);
    if (job.mode === 'inspect') return { sha: latest };
    if (input.reviewedBase && input.reviewedBase !== latest) throw new Error('Reviewed base changed. Request a new revision.');
    const base = job.mode === 'deliver' ? latest : project.base;
    if (!base) throw new Error('Project has no pinned planning revision');
    let checkout = base;
    if (job.mode === 'review') {
      const submission = input.submission;
      if (!submission || submission.task !== input.task?.id ||
        await lookup('refs/heads/' + submission.ref) !== submission.sha) throw new Error('Review branch changed');
      checkout = submission.sha;
    }
    await download(checkout);
    await git(['worktree', 'add', '--detach', workspace, checkout], 'Create isolated worktree');
    worktreeReady = true;
    if (job.mode === 'deliver') {
      if (!config.publisher) throw new Error('Enable publishing on the designated runner');
      const plan = input.plan;
      if (!plan) throw new Error('Delivery requires an approved plan');
      const head = prefix + '/integration';
      const destination = 'refs/heads/' + head;
      const checkNames = verificationLabels(plan);
      // Look up the whole branch, including closed and retargeted PRs. A retry
      // must not create a second PR or replace an existing one.
      const list = async (targetSha: string) => {
        const output = await gh(['pr', 'list', '--repo', githubSlug, '--head', head,
          '--state', 'all', '--limit', String(recoveryLimit), '--json', 'url,headRefName,headRefOid,baseRefName,body,isCrossRepository,isDraft,state'],
          'Look up existing pull request');
        return existingDelivery(output, project.repository, head, project.branch, targetSha);
      };
      await confirmLease();
      const existing = isLocal ? undefined : await list(base);
      const readRefs = async () => {
        const refs = (await git(['ls-remote', '--refs', origin, target, destination], 'Check delivery branches')).split(/\r?\n/);
        const lookupRef = (name: string) => refs.find(line => line.endsWith('\t' + name))?.split('\t')[0];
        return { target: sha.parse(lookupRef(target)), integration: sha.optional().parse(lookupRef(destination)) };
      };
      const changed = 'Integration branch changed. Inspect the branch before retrying.';
      const moved = 'Delivery target changed. Request a new revision.';
      const confirmRefs = async (expected: string, targetSha: string) => {
        const refs = await readRefs();
        if (refs.integration !== expected) throw new Error(changed);
        if (refs.target !== targetSha) throw new Error(moved);
      };
      // An interrupted publication may leave a branch without a visible PR.
      // Never replace that branch. Rebuild the approved history and reuse its
      // exact commit only when it passes the same validation as a recovered PR.
      const initial = await readRefs();
      const prior = initial.integration;
      if (existing && prior !== existing.headRefOid) throw new Error(changed);
      if ((prior || input.reviewedBase) && initial.target !== base) throw new Error(moved);
      const confirmDelivery = async (url: string, integrated: string, targetSha: string, created = false) => {
        await confirmLease();
        const current = await list(targetSha);
        if (current?.url !== url || current.headRefOid !== integrated) {
          throw new Error('Could not confirm the verified pull request. Inspect the integration branch.');
        }
        // An owner may have promoted an earlier draft. Recovery never changes its status.
        if (created && !current.isDraft) throw new Error('Expected a draft pull request. Inspect its status on GitHub.');
        await confirmRefs(integrated, targetSha);
        return completionSchemas.deliver.parse({ url, branch: head, sha: integrated, base: targetSha, checks: checkNames });
      };

      let candidate = initial.target;
      for (let pass = 0; pass < 3; pass++) {
        await download(candidate);
        await work(['reset', '--hard', candidate], 'Reset integration worktree');
        await work(['clean', '-ffdx'], 'Clean integration worktree');
        await apply(input.commits);
        let integrated = sha.parse(await work(['rev-parse', 'HEAD'], 'Resolve integration commit'));
        if (prior) {
          // Cherry-picks can differ in committer timestamp. Compare the tree at
          // every step and require one linear path from the same base.
          await download(prior);
          const history = (revision: string) => work(['log', '--first-parent', '--no-show-signature', '--no-notes',
            '--format=%T %P', '--max-count=' + input.commits.length, revision], 'Inspect integration history');
          const expected = await history(integrated);
          const actual = await history(prior);
          if (!matchesIntegration(expected, actual, input.commits.length, candidate)) {
            throw new Error('Existing branch does not match the approved integration. Request a new revision.');
          }
          integrated = prior;
          await work(['reset', '--hard', integrated], 'Check out recovered integration');
        }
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
        if (existing) return await confirmDelivery(existing.url, integrated, candidate);
        await confirmLease();
        const afterChecks = await readRefs();
        if (afterChecks.integration !== prior) throw new Error(changed);
        if (afterChecks.target !== candidate) {
          if (prior || input.reviewedBase) throw new Error(moved);
          candidate = afterChecks.target;
          progress('Target moved during verification. Integrating again.');
          continue;
        }

        if (!prior) {
          // An empty expected value enforces creation only, even if a concurrent
          // writer just created the branch at an ancestor of this commit.
          await work(['push', '--force-with-lease=' + destination + ':', origin, integrated + ':' + destination],
            'Create verified integration branch');
        }
        if (isLocal) {
          await confirmRefs(integrated, candidate);
          return { url: null, branch: head, sha: integrated, base: candidate, checks: checkNames };
        }
        await confirmLease();
        const appeared = await list(candidate);
        if (appeared) return await confirmDelivery(appeared.url, integrated, candidate);
        await confirmRefs(integrated, candidate);
        const taskSummary = input.commits.map(commit => '- ' + commit.task + ' · ' +
          commit.summary.replace(/\s+/g, ' ').slice(0, 240) + ' (' + commit.sha.slice(0, 8) + ')').join('\n');
        const body = [
          '<!-- swarm-verification: ' + integrated + ' ' + candidate + ' -->',
          '## Summary', plan.summary, '## Completed tasks', taskSummary,
          '## Verification', 'Verified commit `' + integrated + '` against target revision `' + candidate + '`.',
          checkNames.map(check => '- Passed · ' + check.replaceAll('`', '')).join('\n'),
        ].join('\n\n');
        const url = await gh(['pr', 'create', '--draft', '--repo', githubSlug, '--head', head, '--base', project.branch,
          '--title', 'Swarm: ' + project.name, '--body-file', '-'], 'Open draft pull request', body);
        return await confirmDelivery(url.split(/\r?\n/).at(-1)!, integrated, candidate, true);
      }
      throw new Error('Target branch kept moving during verification. Retry delivery.');
    }

    const adapter = config.adapters.find(adapter => adapter.name === job.adapter);
    if (!adapter) throw new Error('Configured adapter is missing: ' + job.adapter);
    let taskParent = checkout;
    if (job.mode === 'implement') {
      await apply(input.commits);
      taskParent = sha.parse(await work(['rev-parse', 'HEAD'], 'Resolve task parent'));
      if (input.repair) {
        const { submission } = input.repair;
        if (submission.task !== input.task?.id || await lookup('refs/heads/' + submission.ref) !== submission.sha) {
          throw new Error('Rejected branch changed. Review the original submission.');
        }
        await download(submission.sha);
        // Keep the previous patch in the index so its replacement is a single, cumulative commit.
        await work(['cherry-pick', '--no-commit', submission.sha], 'Restore rejected work');
      }
    }
    const result = await runAdapter(adapter, adapterJob.parse({ ...job, workspace, townHall: options.townHall }), signal, progress, options.postMessage);
    if (job.mode === 'review') {
      if (await work(['status', '--porcelain'], 'Confirm clean review') ||
        await work(['rev-parse', 'HEAD'], 'Confirm submitted commit') !== checkout ||
        await lookup('refs/heads/' + input.submission!.ref) !== checkout) {
        throw new Error('Review changed the worktree or the submitted branch moved');
      }
      return completionSchemas.review.parse({ ...result, sha: checkout });
    }
    if (job.mode !== 'implement') return result;
    const task = input.task;
    if (!task) throw new Error('Implementation job is missing a task');
    const implementation = z.object({ summary: z.string(), checks: z.array(z.string()) }).parse(result);
    if (taskParent !== await work(['rev-parse', 'HEAD'], 'Confirm task parent')) {
      throw new Error('Implementation changed the task commit. Leave edits in the worktree.');
    }
    await work(['add', '-A', '--'], 'Stage task files');
    const tree = sha.parse(await work(['write-tree'], 'Record task tree'));
    if (options.townHall) await checkTaskTree(workspace, taskParent, tree, options.townHall.token, signal);
    // Bind the task to exactly the checked tree and approved prerequisites.
    const commit = sha.parse(await work(['-c', 'user.name=Swarm', '-c', 'user.email=swarm@users.noreply.github.com',
      '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', taskParent, '-m', task.title], 'Commit task work'));
    const ref = prefix + '/' + task.id + '/' + job.attempt;
    await confirmLease();
    await work(['push', origin, commit + ':refs/heads/' + ref], 'Publish task commit');
    return { ...implementation, task: task.id, ref, sha: commit };
  } finally {
    if (worktreeReady) {
      await execute('git', ['worktree', 'remove', '--force', workspace],
        { cwd: mirror, signal: AbortSignal.timeout(10_000) }).catch(() => {});
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
