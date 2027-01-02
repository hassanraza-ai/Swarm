import type { CompanyControl, RunnerView } from '../shared/views.js';
import { readiness } from './readiness.js';
import './onboarding.css';

export function FirstRoom({ runners, people, navigate, control, stale }: {
  runners: RunnerView[]; people: number; navigate: (path: string) => void; control?: CompanyControl; stale: boolean;
}) {
  const { count, managed, direct, reasons } = readiness(runners, Date.now());
  const computer = !stale && (managed || direct);
  const project = !stale && (managed || (direct && people > 0));
  return <section className="panel first-room" aria-labelledby="first-room-heading">
    <div className="section-head wrap">
      <h2 id="first-room-heading">Open your first project room</h2>
      <span className="setup-note">{stale ? 'Waiting for connection' : count + (count === 1 ? ' computer' : ' computers') + ' ready for timed work'}</span>
    </div>
    <ol>
      <li>
        <small>{computer ? '✓ Connected' : '01 · Computer'}</small>
        <h3>Connect a runner</h3>
        {stale ? <p>Reconnect to check computer access.</p> : <>
          {managed && <p>Available computers cover managed planning and publishing.</p>}
          {!managed && direct && <p>Direct assignments are available with an active employee.</p>}
          {reasons.map(reason => <p key={reason}>{reason}</p>)}
        </>}
        <button className={computer ? 'button secondary' : 'button'} onClick={() => navigate('/runners')}>
          {computer ? 'Review computers' : 'Set up a computer'}</button>
      </li>
      <li>
        <small>{stale || !people ? '02 · People' : '✓ ' + people + ' active'}</small>
        <h3>Choose a team</h3>
        <p>Start with a preset or hire one employee. You can assign roles later when you review a managed plan.</p>
        <button className={computer && !project ? 'button' : 'button secondary'}
          onClick={() => navigate('/employees')}>Open People</button>
      </li>
      <li>
        <small>03 · Project</small>
        <h3>Set a goal and budget</h3>
        <p>Use a GitHub repository your computers can access. Planning can use provider credits before you approve the plan.</p>
        {project && !managed && <p>Choose Direct assignment in Workflow.</p>}
        <button className={project ? 'button' : 'button secondary'} onClick={() => navigate('/projects/new')}>Create a project</button>
      </li>
    </ol>
    <p role="status">{stale || !control ? 'Check company activity before starting.' : control.paused
      ? 'New rooms will wait until you resume the company.'
      : 'Use Pause company to review and hold work across rooms. Requests already sent may still finish.'}</p>
  </section>;
}

export function PairGuide() {
  return <details className="panel pair-guide" open>
    <summary>Set up a new computer</summary>
    <p>In a trusted Swarm checkout on the other computer, install Git, Node.js 22.13 or later and your provider CLI.
      Run these commands for a new configuration.</p>
    <pre><code>{'npm ci\nnpm run build\nnpm run runner -- init .runner/config.json ' + location.origin}</code></pre>
    <p>For a pairing rehearsal without a paid model, append <code>--reference</code> to the init command.
      Keep the company paused if you only want to check setup.</p>
    <p>Check the server address and adapter in <code>.runner/config.json</code>. For live work, sign in to your provider and give Git access
      to the repository. On the computer that should open pull requests, sign in to GitHub CLI and
      set <code>"publisher": true</code> before pairing.</p>
    <pre><code>npm run runner -- pair .runner/config.json</code></pre>
    <p>Keep the terminal open. Enter its code under <strong>Pair a computer</strong> and check the name,
      adapters and publishing permission before approving. After the terminal confirms pairing, run</p>
    <pre><code>npm run runner -- start .runner/config.json</code></pre>
    <p>Leave it running, then return to HQ. The separate enrollment code is for an alternative setup.</p>
  </details>;
}
