// Offline adapter for the office and keyboard parity run. Fail exactly the
// first implementation, then perform real work and review in the worktrees.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const job = JSON.parse(input);
if (job.mode === 'implement' && job.attempt === 1) {
  console.error('Deliberate first-attempt failure');
  process.exitCode = 1;
} else {
  const reference = fileURLToPath(new URL('../dist/runner/reference.js', import.meta.url));
  process.stdout.write(execFileSync(process.execPath, [reference], { input }));
}
