import { checkRateLimit } from './github-rate.js';
import type { ReplyReader, ReplyScanner } from './github-replies.js';
import { createAppAuth } from '@octokit/auth-app';
import { z } from 'zod';

const positive = z.coerce.number().int().positive();
const settings = z.object({
  appId: positive, installationId: positive, repositoryId: positive, botId: positive,
  repository: z.string().regex(/^[\w-]+\/[\w.-]+$/).refine(name => !['.', '..'].includes(name.split('/')[1])),
  privateKey: z.string().min(1),
});
export function issueSettings(env: NodeJS.ProcessEnv) {
  const input = {
    appId: env.SWARM_ISSUES_APP_ID, installationId: env.SWARM_ISSUES_INSTALLATION_ID,
    repositoryId: env.SWARM_ISSUES_REPOSITORY_ID, botId: env.SWARM_ISSUES_BOT_ID,
    repository: env.SWARM_ISSUES_REPOSITORY, privateKey: env.SWARM_ISSUES_PRIVATE_KEY?.replaceAll('\\n', '\n'),
  };
  if (!Object.values(input).some(Boolean)) return;
  const parsed = settings.safeParse(input);
  if (!parsed.success) throw new Error('Incomplete or invalid SWARM_ISSUES configuration. See docs/setup.md.');
  return parsed.data;
}

export type Destination = { repository: string; repositoryId: number };
export type Publication = {
  issue: number | null;
  title: string;
  body: string;
  marker: string;
  reconcile: boolean;
  reviewAttempt?: number;
};
export interface Mailbox extends Destination {
  publish: (item: Publication, beforeWrite?: () => Promise<void>) => Promise<number>;
}

type Client = Mailbox & ReplyReader & ReplyScanner & { verifyAccess(): Promise<void> };

export function githubIssues(config: z.infer<typeof settings>): Client {
  const auth = createAppAuth({ appId: config.appId, privateKey: config.privateKey });
  return issueClient(config, async refresh => (await auth({
    refresh,
    type: 'installation', installationId: config.installationId,
    repositoryIds: [config.repositoryId], permissions: { issues: 'write' },
  })).token);
}

const resource = z.object({
  user: z.object({ id: z.number() }).nullable(),
  number: z.number().int().positive().optional(), body: z.string().nullable(),
  state: z.string().optional(), pull_request: z.unknown().optional(),
});
function checkIssue(item: z.infer<typeof resource>, botId: number) {
  if (!item.number || item.pull_request || item.state !== 'open' || item.user?.id !== botId)
    throw new Error('Review the coordination issue before continuing.');
  return item.number;
}

// The caller stores only opaque operation IDs and public issue numbers. Credentials
// stay server-side and never travel to the browser, agents or portable packages.
export function issueClient(config: Destination & { botId: number }, authorize: (refresh: boolean) => Promise<string>,
  request: typeof fetch = fetch): Client {
  const { repository, repositoryId, botId } = config;
  async function connection(refresh = false) {
    const token = await authorize(refresh);
    async function api(path: string, body?: { title?: string; body: string }) {
      const response = await request('https://api.github.com/repos/' + repository + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) await checkRateLimit(response, !!body);
      if (!response.ok) throw new Error('GitHub returned status ' + response.status);
      return response.json();
    }
    const metadata = z.object({ id: z.number(), private: z.boolean(), full_name: z.string(), has_issues: z.boolean() }).parse(await api(''));
    if (!metadata.private || !metadata.has_issues || metadata.id !== repositoryId ||
        metadata.full_name.toLowerCase() !== repository.toLowerCase()) throw new Error('Coordination repository changed.');
    return api;
  }
  async function verifyThread(api: Awaited<ReturnType<typeof connection>>, issue: number, marker: string) {
    const ticket = resource.parse(await api('/issues/' + issue));
    if (checkIssue(ticket, botId) !== issue || !ticket.body?.endsWith('<!-- ' + marker + ':issue -->'))
      throw new Error('Issue identity changed.');
  }
  return { repository, repositoryId, async verifyAccess() { await connection(true); }, async listReplies(issue, marker, page) {
    const api = await connection();
    await verifyThread(api, issue, marker);
    const path = '/issues/' + issue;
    const rows = z.array(z.object({
      id: z.number().int().positive(),
      user: z.object({ type: z.string(), id: z.number().int().positive() }).nullable(),
    })).max(100).parse(await api(path + '/comments?per_page=100&page=' + page));
    return { more: rows.length === 100, comments: rows.flatMap(row => row.user?.type === 'User'
      ? [{ commentId: String(row.id), authorId: String(row.user.id) }] : []) };
  }, async readReply(issue, marker, commentId, authorId) {
    const api = await connection();
    await verifyThread(api, issue, marker);
    const value = z.object({
      id: z.number().int(), body: z.string(), issue_url: z.string(),
      user: z.object({ login: z.string().min(1).max(80), id: z.number().int(), type: z.string() }).nullable(),
    }).parse(await api('/issues/comments/' + commentId));
    if (String(value.id) !== commentId || value.user?.type !== 'User' ||
      String(value.user.id) !== authorId || !value.body.trim() ||
      value.issue_url.toLowerCase() !== 'https://api.github.com/repos/' + repository.toLowerCase() + '/issues/' + issue)
      return null;
    return { login: value.user.login, text: value.body.trim() };
  }, async publish(item, beforeWrite) {
    const api = await connection();
    const path = item.issue ? '/issues/' + item.issue + '/comments' : '/issues';
    if (item.issue) await verifyThread(api, item.issue, item.marker);
    const key = item.marker + (!item.issue ? ':issue' : item.reviewAttempt ? ':review-' + item.reviewAttempt : ':result');
    const body = item.body + '\n\n<!-- ' + key + ' -->';
    // An edited comment can retain the marker but name a different commit or reviewer.
    const normalize = (text: string) => text.replaceAll('\r\n', '\n');
    const matches = (row: z.infer<typeof resource>) => row.user?.id === botId &&
      normalize(row.body ?? '') === normalize(body);
    if (item.reconcile) {
      // Never blindly repeat a POST after a timeout. Scan for the bot's unique marker.
      for (let page = 1; page <= 10; page++) {
        const rows = resource.array().parse(await api(path + '?per_page=100&page=' + page + (item.issue ? '' : '&state=all')));
        const found = rows.find(matches);
        if (found) return item.issue ?? checkIssue(found, botId);
        if (rows.length < 100) break;
      }
      throw new Error('No confirmed receipt found.');
    }
    await beforeWrite?.();
    const result = resource.parse(await api(path, {
      ...(item.issue ? {} : { title: item.title }),
      body,
    }));
    if (!matches(result)) throw new Error('Unverified receipt.');
    return item.issue ?? checkIssue(result, botId);
  } };
}
