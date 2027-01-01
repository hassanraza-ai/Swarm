// Offline process boundary check. Fail if the page is missing or reaches review.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const job = JSON.parse(input);
if (job.mode === 'implement') {
  assert.equal(job.input.knowledge?.body, 'Private guide for ' + job.project.name);
  assert.equal(job.input.knowledge?.revision, 2);
} else {
  assert.equal(job.mode, 'review');
  assert.equal(job.input.knowledge, undefined);
  assert.ok(!input.includes('Private guide'));
}
const reference = fileURLToPath(new URL('../dist/runner/reference.js', import.meta.url));
process.stdout.write(execFileSync(process.execPath, [reference], { input }));
