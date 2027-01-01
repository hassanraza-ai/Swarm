import type { Database } from './db.js';

export class GitHubRateLimit extends Error {
  constructor(readonly retryAt: Date, readonly sentWrite: boolean) {
    super('GitHub rate limit reached.');
  }
}

// Some permission failures are also 403s. Keep them on the ordinary recovery path.
export async function checkRateLimit(response: Response, sentWrite: boolean) {
  if (response.status !== 403 && response.status !== 429) return;
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
  const retry = response.headers.get('retry-after');
  if (response.status === 403 && !exhausted && !retry) {
    const data = await response.json().catch(() => null);
    if (typeof data?.message !== 'string' || !/rate limit/i.test(data.message)) return;
  }
  const now = Date.now();
  const delay = Number(retry);
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  const deadline = Math.max(now + 60_000,
    Number.isSafeInteger(delay) && delay > 0 ? now + delay * 1000 : 0,
    exhausted && Number.isSafeInteger(reset) ? reset * 1000 + 1000 : 0);
  throw new GitHubRateLimit(new Date(deadline <= 8.64e15 ? deadline : now + 60_000), sentWrite);
}

// The coordinator uses one installation per private coordination repository.
// $1 is the repository ID in each claim query. Already-started calls may finish.
export const rateAvailable = `NOT EXISTS (
  SELECT 1 FROM github_limits WHERE repository_id=$1 AND retry_at>now()
)`;

export async function deferGitHub(db: Database, repositoryId: number, limit: GitHubRateLimit) {
  // Double the minimum wait on repeated limits, up to an hour. A concurrent
  // response can extend but never shorten a previously recorded deadline.
  await db.query(`INSERT INTO github_limits AS l(repository_id,retry_at,delay_minutes)
    VALUES ($1,$2,1)
    ON CONFLICT(repository_id) DO UPDATE SET
      delay_minutes=CASE WHEN l.retry_at < now()-interval '5 minutes' THEN 1
        ELSE least(60,2*l.delay_minutes) END,
      retry_at=greatest(l.retry_at,excluded.retry_at,
        CASE WHEN l.retry_at >= now()-interval '5 minutes'
          THEN now()+least(60,2*l.delay_minutes)*interval '1 minute' END)`,
  [String(repositoryId), limit.retryAt]);
}
