#!/usr/bin/env node
// Substitute for gh on the isolated reviewer. The Git objects are real and
// the repository is file-only. A second creation fails even after restart.
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const [operation, action, ...args] = process.argv.slice(2);
const value = option => args[args.indexOf(option) + 1];
if (operation === 'api') {
  if (action !== '--hostname' || args[0] !== 'github.com' || value('--method') !== 'GET') process.exit(4);
  if (args.includes('repos/fixture/reports')) console.log(JSON.stringify({
    full_name: 'fixture/reports', private: !process.env.SWARM_TEST_PUBLIC, archived: false, disabled: false,
    pull: !process.env.SWARM_TEST_NO_READ, push: !process.env.SWARM_TEST_NO_PUSH,
  }));
  else if (args.includes('repos/fixture/reports/commits/main')) console.log(process.env.SWARM_TEST_CSV_BASE);
  else process.exit(5);
  process.exit(0);
}
const record = process.env.SWARM_TEST_CSV_DRAFT;
if (!record || operation !== 'pr' || value('--repo') !== 'fixture/reports') process.exit(2);
if (action === 'list') {
  console.log(existsSync(record) ? readFileSync(record, 'utf8') : '[]');
} else if (action === 'create' && args.includes('--draft') && value('--base') === 'main') {
  const headRefName = value('--head');
  const headRefOid = execFileSync('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/' + headRefName],
    { encoding: 'utf8' }).split(/\s/)[0];
  const url = 'https://github.com/fixture/reports/pull/1';
  writeFileSync(record, JSON.stringify([{ url, isDraft: true, state: 'OPEN', isCrossRepository: false,
    baseRefName: 'main', headRefName, headRefOid, body: readFileSync(0, 'utf8') }]), { flag: 'wx' });
  console.log(url);
} else process.exit(3);
