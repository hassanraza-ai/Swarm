import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { checked } from '../src/runner/process.js';
import { createApp } from '../src/server/app.js';
import { migrate } from '../src/server/db.js';
import type { Mailbox, Publication } from '../src/server/github-issues.js';
import { ingestReply } from '../src/server/github-replies.js';
import { flushPublication } from '../src/server/mailbox.js';
import { resumeAfterPublication } from '../src/server/workflow.js';
import { completionSchemas } from '../src/shared/protocol.js';
import type { ProjectView } from '../src/shared/views.js';

const connectionString = process.env.SWARM_TEST_DATABASE_URL;
const cli = resolve('dist/runner/index.js');
const configure = resolve('examples/csv-pilot/configure.mjs');
const origin = 'https://company.example.test';
const destination = { repository: 'fixture/coordination', repositoryId: 123 };
const webhook = { ...destination, installationId: 7, secret: randomUUID() };

async function until<T>(probe: () => Promise<T | undefined>, reason: string) {
  const deadline = Date.now() + 45000;
  do {
    const result = await probe();
    if (result !== undefined) return result;
    await delay(250);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + reason);
}

test('two CLI runners deliver the CSV pilot through restart, duplicate reply, phone decision and revocation', {
  skip: !connectionString || process.platform === 'win32', timeout: 150000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'csv-shared-'));
  const schema = 'csv_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = () => new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  let db = pool();
  const children = new Set<ChildProcess>();
  let server: Server | undefined;
  const password = randomUUID();
  let port = 0;
  async function listen() {
    await migrate(db);
    server = createApp(db, { origin, ownerPassword: password, mailbox: destination, webhook }).listen(port, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  }
  async function close() {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await db.end();
  }
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await listen();
    const address = 'http://127.0.0.1:' + port;
    const endpoint = address + '/api/v1';
    const seed = join(root, 'seed'), remote = join(root, 'pilot.git'), bin = join(root, 'bin');
    await mkdir(bin);
    await copyFile('tests/fixtures/csv-github.cjs', join(bin, 'gh'));
    await chmod(join(bin, 'gh'), 0o700);
    await cp('examples/csv-pilot/starter', seed, { recursive: true });
    const draft = join(root, 'draft.json');
    const env: NodeJS.ProcessEnv = {
      PATH: bin + delimiter + process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_ALLOW_PROTOCOL: 'file', GH_TOKEN: 'offline',
    };
    for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const git = (args: string[], cwd = seed) => checked('git', args, 'CSV pilot Git', { cwd, env });
    await git(['init', '-b', 'main']);
    await git(['add', '.']);
    // Use the same automation identity as local package creation for disposable repos.
    await git(['-c', 'user.name=Swarm', '-c', 'user.email=swarm@users.noreply.github.com', 'commit', '-m', 'Reports starter']);
    const base = await git(['rev-parse', 'HEAD']);
    await git(['clone', '--bare', seed, remote]);
    await git(['config', '--global', 'url.' + remote + '.insteadOf', 'https://github.com/fixture/reports.git']);

    const check = (expected: string, extra: NodeJS.ProcessEnv = {}) => checked(process.execPath,
      [resolve('examples/csv-pilot/check-source.mjs'), 'https://github.com/fixture/reports'], 'Source check',
      { env: { ...env, SWARM_TEST_CSV_BASE: expected, ...extra } });
    assert.match(await check(base), new RegExp(base));
    await assert.rejects(check(base, { SWARM_TEST_PUBLIC: '1' }), /Source check failed/);
    await assert.rejects(check('0'.repeat(40)), /Source check failed/);

    // A replacement verification command must be rejected without executing it.
    const changed = join(root, 'changed');
    const marker = join(root, 'executed');
    await git(['clone', '--local', remote, changed]);
    await git(['remote', 'remove', 'origin'], changed);
    await writeFile(join(changed, 'verify.cjs'), "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'ran')");
    await git(['-c', 'user.name=Swarm', '-c', 'user.email=swarm@users.noreply.github.com', 'commit', '-am', 'Alter pilot check'], changed);
    const otherConfig = join(root, 'changed-config');
    await git(['config', '--file', otherConfig, 'url.' + changed + '.insteadOf', 'https://github.com/fixture/reports.git']);
    await assert.rejects(check(await git(['rev-parse', 'HEAD'], changed), { GIT_CONFIG_GLOBAL: otherConfig }), /Source check failed/);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });

    let cookie = '';
    async function request(route: string, body?: object, bearer?: string) {
      return fetch(endpoint + route, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Origin: route.startsWith('/phone/') ? 'https://localhost' : origin,
          ...(bearer ? { Authorization: 'Bearer ' + bearer } : { Cookie: cookie }) },
        signal: AbortSignal.timeout(8000),
      });
    }
    async function ok(route: string, body?: object, bearer?: string) {
      const res = await request(route, body, bearer);
      assert.ok(res.ok, route + ' returned ' + res.status);
      return res.json();
    }
    const login = await request('/login', { password });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie')!.split(';')[0];
    async function pair(role: 'builder' | 'reviewer') {
      const config = join(root, role, 'runner.json');
      const own = role === 'reviewer' ? { ...env, SWARM_TEST_CSV_DRAFT: draft } : env;
      await checked(process.execPath, [configure, role, address, config], 'Pilot setup', { env: own });
      const launch = (action: string) => {
        const child = spawn(process.execPath, [cli, action, config], {
          cwd: join(root, role), env: own, stdio: ['ignore', 'pipe', 'ignore'], signal: t.signal,
        });
        children.add(child);
        child.once('close', () => children.delete(child));
        return child;
      };
      const pairing = launch('pair');
      const paired = once(pairing, 'close');
      let output = '';
      pairing.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
      const code = await until(async () => {
        assert.equal(pairing.exitCode, null, 'Runner exited before pairing');
        return /code ([A-F0-9-]{14}) /.exec(output)?.[1].replaceAll('-', '');
      }, 'a pairing code');
      const preview = await ok('/pairings/preview', { code });
      assert.equal(preview.registration.publisher, role === 'reviewer');
      assert.equal(preview.registration.adapters.length, 1);
      await ok('/pairings/' + preview.id + '/decision', { approve: true });
      assert.equal((await paired)[0], 0);
      const credentials = JSON.parse(await readFile(config + '.credentials.json', 'utf8'));
      const runner = launch('start');
      runner.stdout.resume();
      return { id: credentials.id as string, token: credentials.token as string, runner };
    }
    const [a, b] = await Promise.all([pair('builder'), pair('reviewer')]);
    assert.notEqual(a.id, b.id);
    const { code } = await ok('/phones/code', {});
    const { credential } = await ok('/phone/connect', { code, name: 'Simulated Android' });
    const [phone] = await ok('/phones');
    const developer = await ok('/employees', { name: 'Alex', title: 'Developer' });
    const reviewer = await ok('/employees', { name: 'Quinn', title: 'Reviewer' });
    const { id } = await ok('/projects', {
      name: 'Reports', objective: 'Add CSV export to the reports page', constraints: '',
      repository: 'https://github.com/fixture/reports', branch: 'main', limits: { attempts: 16, minutes: 2 },
      lead: { runnerId: a.id, adapter: 'csv-builder' }, publisherId: b.id, runnerIds: [a.id, b.id],
    });
    const path = '/projects/' + id;
    const view = (): Promise<ProjectView> => ok(path);
    const waitFor = (matches: (v: ProjectView) => boolean, reason: string) => until(async () => {
      assert.equal(a.runner.exitCode, null);
      assert.equal(b.runner.exitCode, null);
      const v = await view();
      assert.notEqual(v.project.phase, 'blocked', v.jobs.find(j => j.status === 'failed')?.error || 'Blocked');
      return matches(v) ? v : undefined;
    }, reason);
    const waiting = await waitFor(v => v.project.phase === 'owner_input', 'lead question');
    const answer = { questionJob: waiting.project.questionJob, answer: 'Visible columns only' };
    await ok('/phone' + path + '/answer', answer, credential);
    assert.equal((await request('/phone' + path + '/answer', answer, credential)).status, 409);
    const proposal = await waitFor(v => v.project.phase === 'review', 'proposal');
    const revision = proposal.revisions[0];
    assert.deepEqual(revision.plan.checks, [{ executable: 'node', args: ['verify.cjs'] }]);
    assert.equal(revision.plan.roles[0].agent.runnerId, a.id);
    const control = '/runners/' + b.id + '/control';
    await ok(control, { paused: true, version: 0 });
    await ok(path + '/approve', { revisionId: revision.id, mailbox: destination,
      review: { employeeId: reviewer.id, runnerId: b.id, adapter: 'csv-review' },
      people: [{ roleId: 'developer', employeeId: developer.id }] });

    // The remote accepts one submission, then the response is lost. Recovery
    // must confirm that marker before it can release the reviewer.
    const writes: Publication[] = [];
    const mailbox: Mailbox = { ...destination, async publish(item, authorize) {
      if (item.reconcile) {
        const seen = writes.find(sent => sent.marker === item.marker && sent.issue === item.issue &&
          sent.body === item.body && sent.reviewAttempt === item.reviewAttempt);
        if (!seen?.issue) throw Error('Missing submission');
        return seen.issue;
      }
      await authorize?.();
      writes.push(item);
      if (item.reviewAttempt) throw Error('Lost submission response');
      return item.issue ?? writes.length;
    } };
    const flush = () => flushPublication(db, mailbox, resumeAfterPublication);
    await waitFor(v => v.jobs.some(j => j.mode === 'implement' && j.status === 'done'), 'developer submission');
    for (let i = 0; i < 3; i++) assert.ok(await flush());
    const submitted = await view();
    assert.ok(!submitted.jobs.some(j => j.mode === 'review'));
    const task = submitted.threads!.find(row => row.taskId === 'export')!;
    assert.equal(task.state, 'reconcile');
    const body = JSON.stringify({ action: 'created', installation: { id: webhook.installationId },
      repository: { full_name: destination.repository, id: destination.repositoryId, private: true },
      issue: { number: task.issue, body: '<!-- swarm-' + task.id + ':issue -->' },
      comment: { id: 91, user: { id: 19, type: 'User' }, body: 'Unconfirmed text' } });
    const delivery = randomUUID();
    const send = async () => {
      const result = await fetch(endpoint + '/github/webhook', { method: 'POST', body, headers: {
        'Content-Type': 'application/json', 'X-GitHub-Event': 'issue_comment', 'X-GitHub-Delivery': delivery,
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', webhook.secret).update(body).digest('hex'),
      } });
      assert.equal(result.status, 202);
    };
    await send();
    await close();
    db = pool();
    await listen();
    await send();
    const source = { ...destination, async readReply(issue: number, marker: string, comment: string, author: string) {
      assert.deepEqual([issue, marker, comment, author], [task.issue, 'swarm-' + task.id, '91', '19']);
      return { text: 'Exclude internal IDs', login: 'pilot' };
    } };
    assert.ok(await ingestReply(db, source));
    assert.equal(await ingestReply(db, source), false);
    assert.ok(await flush());
    assert.equal(await flush(), false);
    const held = await view();
    assert.deepEqual(held.jobs.filter(j => j.mode === 'review').map(j => [j.runnerId, j.status]), [[b.id, 'queued']]);
    assert.equal(await ok('/runner/claim', {}, b.token), null);
    await ok(control, { paused: false, version: 1 });
    await waitFor(v => v.jobs.some(j => j.mode === 'review' && j.status === 'done'), 'independent review');
    assert.ok(await flush());
    const delivered = await waitFor(v => v.project.phase === 'delivered', 'draft publication');
    assert.equal(await flush(), false);
    assert.equal(writes.filter(item => !item.issue).length, 2);
    assert.deepEqual(writes.filter(item => item.issue).map(item => item.reviewAttempt), [1, undefined]);
    assert.deepEqual(delivered.project.decisions.map(d => d.answer), [answer.answer]);
    assert.equal(delivered.discussion.filter(post => post.text.includes('Exclude internal IDs')).length, 1);
    const jobs = delivered.jobs.filter(j => ['implement', 'review', 'deliver'].includes(j.mode));
    assert.deepEqual(jobs.map(j => [j.mode, j.runnerId, j.attempt]), [
      ['implement', a.id, 1], ['review', b.id, 1], ['deliver', b.id, 1],
    ]);
    const submission = completionSchemas.implement.parse(jobs[0].result);
    const review = completionSchemas.review.parse(jobs[1].result);
    assert.equal(review.sha, submission.sha);
    assert.ok(review.criteria.every(c => c.passed));
    const result = completionSchemas.deliver.parse(delivered.project.delivery);
    const prs = JSON.parse(await readFile(draft, 'utf8'));
    assert.equal(prs.length, 1);
    assert.equal(prs[0].isDraft, true);
    assert.equal(prs[0].headRefOid, result.sha);
    assert.equal(result.url, prs[0].url);
    assert.equal(result.base, base);
    assert.equal(await git(['rev-parse', 'main'], remote), base);
    assert.equal(await git(['rev-parse', 'refs/heads/' + result.branch], remote), result.sha);
    assert.equal(await git(['diff', '--name-only', base, result.sha], remote), 'export.js');
    assert.equal(await git(['diff', '--name-only', submission.sha, result.sha], remote), '');
    assert.deepEqual(result.checks, ['node verify.cjs']);
    await ok('/phones/' + phone.id + '/revoke', {});
    assert.equal((await request('/phone' + path + '/answer', answer, credential)).status, 401);
    const { preview } = await ok(control);
    await ok('/runners/' + b.id + '/revoke', { preview });
    assert.equal((await request('/runner/claim', {}, b.token)).status, 401);
  } finally {
    await Promise.all([...children].map(async child => {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }));
    await close();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
