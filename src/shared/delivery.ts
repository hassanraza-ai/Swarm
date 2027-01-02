import { repository, sha } from './protocol.js';

// Project packages can outlive a checkout or be reopened on another computer.
// Only navigate to the project's own PR and the two recorded Git objects.
export function projectPullRequest(source: string, url: string | null): url is string {
  if (typeof url !== 'string' || !repository.safeParse(source).success) return false;
  const prefix = source.replace(/\.git$/, '') + '/pull/';
  return url.toLowerCase().startsWith(prefix.toLowerCase()) && /^[1-9]\d*$/.test(url.slice(prefix.length));
}

export function reviewLinks(source: string, delivery: { url: string | null; base: string; sha: string }) {
  if (!projectPullRequest(source, delivery.url) || !sha.safeParse(delivery.base).success ||
    !sha.safeParse(delivery.sha).success) return;
  const diff = source.replace(/\.git$/, '') + '/compare/' + delivery.base + '...' + delivery.sha;
  return { pull: delivery.url, diff };
}
