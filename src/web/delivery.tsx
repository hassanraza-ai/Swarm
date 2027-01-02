import { reviewLinks } from '../shared/delivery.js';
import type { ProjectView } from '../shared/views.js';

type Project = ProjectView['project'];

function GitHubReview({ repository, delivery }: { repository: string; delivery: NonNullable<Project['delivery']> }) {
  const links = reviewLinks(repository, delivery);
  if (!links) return <p role="alert" className="error">Could not verify the review links for this repository.</p>;
  return <>
    <p>The pull request may have changed. Compare its latest commit with the verified commit before merging.</p>
    <div className="inline wrap">
      <a className="button" href={links.diff} target="_blank" rel="noreferrer">View verified diff ↗</a>
      <a className="button secondary" href={links.pull} target="_blank" rel="noreferrer">Review pull request ↗</a>
    </div>
    <details>
      <summary>Full commit IDs</summary>
      <p>Verified commit <code>{delivery.sha}</code></p>
      <p>Target at verification <code>{delivery.base}</code></p>
    </details>
  </>;
}

export function DeliveryPanel({ project, busy, apply }: { project: Project; busy: boolean; apply: () => void }) {
  const { delivery, setup } = project;
  if (!delivery) return null;
  const local = setup.repository === 'local' && delivery.url === null;
  return <section className="panel decision delivery">
    <h2>{local ? 'Verified local branch' : 'Verified pull request'}</h2>
    <p>Commit <code>{delivery.sha.slice(0, 8)}</code> was verified against <code>{delivery.base.slice(0, 8)}</code>.</p>
    <ul>{delivery.checks.map((check, index) => <li key={index}>{check}</li>)}</ul>
    {local ? <>
      <p><code>{delivery.branch}</code></p>
      {delivery.applied ? <p>Applied to the local target branch.</p> :
        <button type="button" className="button" disabled={busy} onClick={apply}>Apply to local branch</button>}
    </> : <GitHubReview repository={setup.repository} delivery={delivery}/>}
  </section>;
}
