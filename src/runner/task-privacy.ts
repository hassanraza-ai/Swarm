import { checked, isolatedEnvironment } from './process.js';

// Inspect the actual Git objects after staging, including binary files, symlinks
// and directory entries. A relay token is ASCII and cannot contain a slash.
// Never put it in argv, Git configuration, errors or a temporary pattern file.
export async function checkTaskTree(cwd: string, parent: string, tree: string, token: string, signal: AbortSignal) {
  const opts = { cwd, signal, env: isolatedEnvironment(), captureStdout: false };
  const objects: string[] = [];
  await checked('git', ['--no-replace-objects', 'rev-list', '--objects', '--no-object-names',
    tree, '^' + parent + '^{tree}'], 'List task objects', {
    ...opts, onStdout: chunk => objects.push(chunk),
  });
  if (!objects.length) return;

  let found = false;
  let tail = '';
  await checked('git', ['--no-replace-objects', 'cat-file', '--batch'], 'Inspect task objects', {
    ...opts, input: objects.join(''),
    onStdout(chunk) {
      if (found) return;
      const text = tail + chunk;
      found = text.includes(token);
      tail = text.slice(1 - token.length);
    },
  });
  if (found) throw new Error('Task files included the live discussion credential');
}
