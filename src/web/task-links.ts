import type { AppPlugin } from '@capacitor/app';

// The app uses its existing authenticated coordinator. Links can name only a
// task on a specific revision. They never supply a host, credential or action.
export type TaskLink = { project: string; key: string };
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const target = new RegExp('^swarmhq://task/(' + uuid + ')/(' + uuid + '/[a-z][a-z0-9-]{0,39})$');

export function parseTaskLink(url: string): TaskLink | undefined {
  const match = target.exec(url);
  if (match && match[0] === url) return { project: match[1], key: match[2] };
}

export function phoneLink(project: string, key: string) {
  const url = 'swarmhq://task/' + project + '/' + key;
  return parseTaskLink(url) && url;
}

export function listenForTasks(app: Pick<AppPlugin, 'getLaunchUrl' | 'addListener'>, receive: (value: TaskLink) => void) {
  let disposed = false, opened = false;
  function accept(url: string) {
    const link = parseTaskLink(url);
    if (link && !disposed) receive(link);
  }
  const listener = app.addListener('appUrlOpen', event => {
    opened = true;
    accept(event.url);
  });
  // A late cold launch response cannot replace a link received since startup.
  void app.getLaunchUrl().then(event => {
    if (event && !opened) accept(event.url);
  }).catch(() => {});
  void listener.catch(() => {});
  return () => {
    disposed = true;
    void listener.then(handle => handle.remove()).catch(() => {});
  };
}
