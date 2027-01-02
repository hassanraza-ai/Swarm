import { native } from './mobile.js';
import { ProjectSnapshot } from './project-snapshot.js';
import type { ThreadView } from '../shared/views.js';

const progress = {
  queued: 'Queued', working: 'Contacting GitHub', reconcile: 'Checking for receipt',
  posted: 'Issue open', uncertain: 'Needs verification', confirmed: 'Result confirmed',
};

function operation(thread: ThreadView) {
  if (!thread.issue) return 'Create issue';
  if (thread.reviewAttempt) return 'Review request · attempt ' + thread.reviewAttempt;
  return 'Result comment';
}

export function Handoffs({ threads, busy, recover }: {
  threads: ThreadView[];
  busy: boolean;
  recover: (id: string, recoveryId: string, confirmedAbsent: boolean) => void;
}) {
  const linked = threads.filter(t => t.issue);
  const retry = threads.find(thread => thread.retryAt)?.retryAt;
  return <section className="panel">
    <h2>GitHub handoffs</h2>
    {retry && <p role="status">GitHub has limited requests. Automatic sync can resume after{' '}
      <time dateTime={retry}>{new Date(retry).toLocaleString()}</time> (your local time).</p>}
    <p>Review waits for each submission receipt. Dependent tasks wait for the final result.</p>
    {!native && !!linked.length && <ProjectSnapshot threads={linked}
      key={JSON.stringify(linked.map(t => [t.id, t.repository, t.issue]))}/>}
    {threads.map(thread => {
      const label = thread.taskId === '$goal' ? 'Objective' : thread.taskId;
      const name = operation(thread);
      const recoveryId = thread.recoveryId;
      return <div key={thread.id} className="tool-row">
        <div>
          <strong>{label}</strong>
          <p><a href={'https://github.com/' + thread.repository + '/issues' + (thread.issue ? '/' + thread.issue : '')}
            target="_blank" rel="noreferrer">{thread.repository}{thread.issue ? ' #' + thread.issue : ''}</a></p>
        </div>
        <span>{!['posted', 'confirmed'].includes(thread.state) && name + ' · '}{progress[thread.state]}</span>
        {thread.state === 'uncertain' && recoveryId && <div className="inline wrap" role="group" aria-label={label + ' recovery'}>
          <button className="button secondary" type="button" disabled={busy || !!retry}
            onClick={() => recover(thread.id, recoveryId, false)}>Check for receipt</button>
          <button className="button secondary" type="button" disabled={busy || !!retry} onClick={() => {
            if (window.confirm(label + ' — ' + name + '\nHave you checked GitHub and confirmed this item is missing? Resending can create a duplicate.'))
              recover(thread.id, recoveryId, true);
          }}>Resend missing item</button>
        </div>}
      </div>;
    })}
  </section>;
}
