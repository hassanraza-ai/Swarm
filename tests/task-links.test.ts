import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppPlugin } from '@capacitor/app';
import { listenForTasks, parseTaskLink, phoneLink, type TaskLink } from '../src/web/task-links.js';

const project = '663ad637-4c38-477e-80bc-02ef17aa7af8';
const revision = '1aef2986-bf8c-4c5b-98fd-d134c67f69a0';
const key = revision + '/csv-1';
const url = 'swarmhq://task/' + project + '/' + key;

test('phone links are exact task references and accept no origin, command or credential', () => {
  assert.equal(phoneLink(project, key), url);
  assert.deepEqual(parseTaskLink(url), { project, key });
  for (const invalid of ['https://task/' + project + '/' + key, url + '/', url + '?approve=1', url + '#secret',
    url + '\n', url.replace('task/', 'example.com/'), url.replace('task/', 'test@task/'), url.replace(project, 'new'),
    url.replace(revision, '..'), url.replace('csv-1', 'csv%2f1'), url.replace('csv-1', 'x'.repeat(41))]) {
    assert.equal(parseTaskLink(invalid), undefined);
  }
  assert.equal(phoneLink(project, key + '/approve'), undefined);
});

test('a new task beats a late launch URL and a disposed listener ignores future links', async () => {
  let open!: (event: { url: string }) => void;
  let launch!: (event: { url: string }) => void;
  let removed = 0;
  const app = {
    addListener: (async (_: string, cb: typeof open) => {
      open = cb;
      return { remove: async () => { removed++; } };
    }) as AppPlugin['addListener'],
    getLaunchUrl: () => new Promise<{ url: string }>(resolve => { launch = resolve; }),
  };
  const received: TaskLink[] = [];
  const stop = listenForTasks(app, task => received.push(task));
  open({ url: url + '?token=ignore' });
  open({ url });
  launch({ url: url + '-old' });
  await Promise.resolve();
  stop();
  open({ url: url + '-disposed' });
  await Promise.resolve();
  assert.equal(removed, 1);
  assert.deepEqual(received, [{ project, key }]);
  const second = listenForTasks(app, task => received.push(task));
  launch({ url: url + '-cold' });
  await Promise.resolve();
  assert.deepEqual(received[1], { project, key: key + '-cold' });
  second();
});
