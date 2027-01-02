// Compare the GitHub CLI's view with the runner's Git transport. No checkout,
// repository commands, pushes, issue writes or provider calls.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checked, execute } from '../../dist/runner/process.js';
import { repository, sha } from '../../dist/shared/protocol.js';

async function checkSource(source, ...extra) {
  const reviewOnly = extra.length === 1 && extra[0] === '--review-only';
  if ((extra.length && !reviewOnly) || !repository.safeParse(source).success || source.endsWith('.git')) {
    throw Error('Provide one GitHub HTTPS repository URL without a path suffix, credentials or query. Only --review-only is optional.');
  }
  const slug = source.slice('https://github.com/'.length);
  const cwd = await mkdtemp(join(tmpdir(), 'swarm-source-check-'));
  const options = { cwd, signal: AbortSignal.timeout(45000),
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } };
  const git = (...args) => checked('git', args, 'Read pilot source with Git', options);
  const api = (path, filter) => checked('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
    'repos/' + slug + path, '--jq', filter], 'Read pilot source with GitHub CLI', options);
  try {
    const info = await api('', '{full_name, private, archived, disabled, pull: .permissions.pull, push: .permissions.push}')
      .then(value => JSON.parse(value)).catch(() => null);
    if (typeof info?.full_name !== 'string' || info.full_name.toLowerCase() !== slug.toLowerCase() ||
      info.private !== true || info.archived !== false || info.disabled !== false || info.pull !== true || (!reviewOnly && info.push !== true)) {
      throw Error('Check GitHub CLI sign-in, the exact private source repository and your ' +
        (reviewOnly ? 'read' : 'read and write') + ' access.');
    }
    const expected = await api('/commits/main', '.sha');
    if (!sha.safeParse(expected).success) throw Error('Could not identify main on GitHub.');
    await git('init', '--bare', '.');
    await git('fetch', '--no-tags', '--depth=1', '--no-recurse-submodules', source + '.git', 'refs/heads/main');
    if (await git('rev-parse', 'FETCH_HEAD') !== expected) throw Error('Git and GitHub disagree on main. Refresh and inspect the target.');
    const names = ['export.js', 'index.html', 'verify.cjs'];
    const entries = (await git('ls-tree', expected)).split('\n');
    if (entries.length !== names.length) throw Error('Expected only the three starter files.');
    for (const [index, name] of names.entries()) {
      const match = /^100644 blob ([0-9a-f]{40})\t(.*)$/.exec(entries[index]);
      if (!match || match[2] !== name) throw Error('Expected regular starter files at the repository root.');
      const ref = match[1];
      const size = Number(await git('cat-file', '-s', ref));
      if (!Number.isSafeInteger(size) || size < 1 || size > 32768) throw Error('Unexpected pilot file size.');
      const blob = await execute('git', ['cat-file', 'blob', ref], options);
      const original = await readFile(new URL('starter/' + name, import.meta.url), 'utf8');
      if (blob.code || blob.stdout.replaceAll('\r\n', '\n') !== original.replaceAll('\r\n', '\n')) {
        throw Error('Starter differs from the trusted local copy of ' + name + '.');
      }
    }
    console.log('Private source and all three starter files matched at ' + expected);
    console.log(reviewOnly ? 'Checked read access only. Use this computer for review only.'
      : 'No write attempted. Confirm draft support and branch permissions separately.');
  } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 3 }); }
}

checkSource(...process.argv.slice(2)).catch(error => {
  console.error(error.code ? 'Could not finish the source check. Check your installation and the local starter.' : error.message);
  process.exitCode = 1;
});
