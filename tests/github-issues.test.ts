import { GitHubRateLimit } from '../src/server/github-rate.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueClient, issueSettings, type Publication } from '../src/server/github-issues.js';

const destination = { repository: 'fixture/private', repositoryId: 91, botId: 11 };
const operation: Publication = { title: 'Task', issue: null, marker: 'swarm-operation', reconcile: false, body: 'Brief' };
const metadata = { id: 91, full_name: destination.repository, private: true, has_issues: true };
const issue = { number: 17, user: { id: 11 }, body: 'Brief\n\n<!-- swarm-operation:issue -->', state: 'open' };

test('private GitHub publication refuses public, replaced or renamed repositories before any writes', async () => {
  assert.equal(issueSettings({}), undefined);
  assert.throws(() => issueSettings({ SWARM_ISSUES_REPOSITORY: 'fixture/private' }), /configuration/);
  for (const changes of [{ private: false }, { id: 7 }, { full_name: 'new/owner' }, { has_issues: false }]) {
    let calls = 0;
    const client = issueClient(destination, async () => 'fixture', async () => {
      calls++;
      return Response.json({ ...metadata, ...changes });
    });
    await assert.rejects(client.publish(operation), /repository changed/);
    assert.equal(calls, 1);
  }
});

test('the GitHub client binds results to the correct bot, thread and operation when reconciling writes', async () => {
  const sent: unknown[] = [];
  let open = true, forged = false;
  const client = issueClient(destination, async () => 'fixture', async (url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture');
    assert.equal(init?.redirect, 'error');
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, 'https://api.github.com');
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      return Response.json({ ...issue, ...body });
    }
    if (parsed.pathname.endsWith('/issues/17')) return Response.json({ ...issue, state: open ? 'open' : 'closed' });
    if (parsed.pathname.endsWith('/comments')) return Response.json([
      { user: { id: forged ? 29 : 11 }, body: 'Result\n\n<!-- swarm-operation:result -->' },
    ]);
    return Response.json(metadata);
  });
  assert.equal(await client.publish(operation), 17);
  assert.deepEqual(sent, [{ title: 'Task', body: issue.body }]);
  const result = { ...operation, issue: 17, body: 'Result' };
  assert.equal(await client.publish(result), 17);
  assert.equal(await client.publish({ ...result, reconcile: true }), 17);
  forged = true;
  await assert.rejects(client.publish({ ...result, reconcile: true }), /No confirmed receipt/);
  open = false;
  await assert.rejects(client.publish(result), /Review the coordination issue/);
  assert.equal(sent.length, 2);
});

test('incoming canonical replies must match the signed author, issue and repository', async () => {
  const client = issueClient(destination, async () => 'fixture', async url => {
    if (String(url).endsWith('/issues/17')) return Response.json(issue);
    if (String(url).endsWith('/issues/18')) return Response.json({ ...issue, number: 18 });
    if (String(url).endsWith('/issues/comments/123')) return Response.json({
      id: 123, body: 'Visible columns only', issue_url: 'https://api.github.com/repos/fixture/private/issues/17',
      user: { type: 'User', id: 99, login: 'fixture-user' },
    });
    return Response.json(metadata);
  });
  assert.deepEqual(await client.readReply(17, operation.marker, '123', '99'), { text: 'Visible columns only', login: 'fixture-user' });
  assert.equal(await client.readReply(18, operation.marker, '123', '99'), null);
  assert.equal(await client.readReply(17, operation.marker, '123', '72'), null);
});

test('recovery checks the linked issue before listing human replies and counts bots when paginating', async () => {
  let requests = 0;
  const client = issueClient(destination, async () => 'fixture', async url => {
    const endpoint = new URL(String(url));
    if (endpoint.pathname.endsWith('/comments')) {
      requests++;
      assert.equal(endpoint.search, '?per_page=100&page=3');
      return Response.json(Array.from({ length: 100 }, (_, index) =>
        ({ id: index + 10, user: index === 2 ? null : { id: 7, type: index ? 'Bot' : 'User' } })));
    }
    if (endpoint.pathname.endsWith('/issues/17')) return Response.json(issue);
    return Response.json(metadata);
  });
  await assert.rejects(client.listReplies(17, 'swarm-other', 3), /identity changed/);
  assert.equal(requests, 0);
  assert.deepEqual(await client.listReplies(17, 'swarm-operation', 3),
    { more: true, comments: [{ commentId: '10', authorId: '7' }] });
});

test('reply import rechecks the live bot issue even after a valid notification or scan', async () => {
  for (const changes of [{ state: 'closed' }, { number: 42 }, { user: { id: 77 } },
    { body: 'Removed marker' }, { pull_request: {} }]) {
    const paths: string[] = [];
    const client = issueClient(destination, async () => 'fixture', async url => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      return Response.json(path.endsWith('/issues/17') ? { ...issue, ...changes } : metadata);
    });
    await assert.rejects(client.readReply(17, operation.marker, '123', '99'), /coordination issue|identity changed/);
    assert.deepEqual(paths, ['/repos/fixture/private', '/repos/fixture/private/issues/17']);
  }
});

test('GitHub rate limits preserve server deadlines and distinguish permission errors from throttling', async () => {
  const now = Date.now();
  const reset = Math.ceil(now / 1000) + 300;
  for (const [status, headers, message, wait, sent] of [
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }, '', 300, false],
    [429, { 'retry-after': '180' }, '', 180, true],
    [403, {}, 'You have exceeded a secondary rate limit.', 60, false],
    [429, { 'retry-after': 'invalid' }, '', 60, false],
    [403, {}, 'Resource not accessible by integration', 0, false],
  ] as const) {
    const client = issueClient(destination, async () => 'fixture', async (_, init) => {
      if (sent && init?.method !== 'POST') return Response.json(metadata);
      return Response.json({ message }, { status, headers });
    });
    await assert.rejects(client.publish(operation), error => {
      if (!wait) return error instanceof Error && error.message === 'GitHub returned status 403';
      return error instanceof GitHubRateLimit && error.sentWrite === sent && error.retryAt.getTime() >= now + wait * 1000;
    });
  }
});

test('a review handoff receipt belongs only to its submission attempt, never to final acceptance', async () => {
  const comments: object[] = [];
  const client = issueClient(destination, async () => 'fixture', async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/issues/17')) return Response.json(issue);
    if (!path.endsWith('/comments')) return Response.json(metadata);
    if (init?.method === 'POST') {
      const comment = { user: issue.user, ...JSON.parse(String(init.body)) };
      comments.push(comment);
      return Response.json(comment);
    }
    return Response.json(comments);
  });
  const submission = { ...operation, issue: 17, reviewAttempt: 1, body: 'Commit ' + 'a'.repeat(40) };
  assert.equal(await client.publish(submission), 17);
  const lookup = { ...submission, reconcile: true };
  assert.equal(await client.publish(lookup), 17);
  await assert.rejects(client.publish({ ...lookup, reviewAttempt: 2 }), /No confirmed receipt/);
  await assert.rejects(client.publish({ ...lookup, reviewAttempt: undefined }), /No confirmed receipt/);
  const receipt = comments[0] as { body: string };
  receipt.body = receipt.body.replaceAll('\n', '\r\n');
  assert.equal(await client.publish(lookup), 17);
  receipt.body = receipt.body.replace('a'.repeat(40), 'b'.repeat(40));
  await assert.rejects(client.publish(lookup), /No confirmed receipt/);
  assert.equal(comments.length, 1);
});

test('restoration uses fresh authorization and the same private repository checks as publication', async () => {
  const refreshed: boolean[] = [];
  let visible = false;
  const client = issueClient(destination, async refresh => { refreshed.push(refresh); return 'fixture'; },
    async () => Response.json({ ...metadata, private: !visible }));
  await client.verifyAccess();
  visible = true;
  await assert.rejects(client.verifyAccess(), /repository changed/);
  assert.deepEqual(refreshed, [true, true]);
});
