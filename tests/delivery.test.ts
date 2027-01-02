import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewLinks } from '../src/shared/delivery.js';

const base = 'a'.repeat(40), sha = 'b'.repeat(40);
const source = 'https://github.com/Example/Reports';
const url = 'https://github.com/example/reports/pull/26';

test('review links pin both Git objects and strip the clone suffix', () => {
  const expected = { pull: url, diff: source + '/compare/' + base + '...' + sha };
  for (const repo of [source, source + '.git']) {
    assert.deepEqual(reviewLinks(repo, { url, base, sha }), expected);
  }
});

test('only a matching GitHub PR and full commit IDs can produce review links', () => {
  for (const invalid of [null, url + '/files', url + '?change=1', url.replace('26', '0'),
    url.replace('example', 'other'), url.replace('github.com', 'github.com.example'), url.replace('/pull/', '/issues/')]) {
    assert.equal(reviewLinks(source, { url: invalid, base, sha }), undefined);
  }
  for (const invalid of ['local', 'https://github.com.example/org/repo', 'https://github.com/org/..']) {
    assert.equal(reviewLinks(invalid, { url: invalid + '/pull/26', base, sha }), undefined);
  }
  for (const invalid of ['main', sha.slice(0, 8), sha + '?q']) {
    assert.equal(reviewLinks(source, { url, base: invalid, sha }), undefined);
    assert.equal(reviewLinks(source, { url, base, sha: invalid }), undefined);
  }
});
