import { comparisonAttempts } from '../shared/comparison.js';
import { useState } from 'react';
import { AttemptReport } from './usage.js';
import type { BudgetIncrease, ProjectSetup } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

export function BudgetFields({ limits, compare }: { limits?: ProjectSetup['limits']; compare?: boolean }) {
  return <fieldset>
    <legend>Agent budget for this run</legend>
    <div className="form-grid">
      <label>Attempt limit<input type="number" min={compare ? comparisonAttempts : 1} max="10000" name="attempts" required defaultValue={Math.max(compare ? comparisonAttempts : 1, limits?.attempts ?? 40)}/></label>
      <label>Minutes per attempt<input type="number" min="1" max="1440" name="minutes" required defaultValue={limits?.minutes ?? 30}/></label>
    </div>
    {compare && <p>Reserve at least four attempts for two submissions and two independent assessments.</p>}
    <p>Planning, reviews, repairs and retries each use an attempt. Unused attempts expire with this run.
      Repository inspection and final verification are separate. Provider charges are unknown and uncapped.</p>
  </fieldset>;
}

export function RunBudget({ project, runners, busy, increase }: {
  project: ProjectView['project']; runners: RunnerView[]; busy: boolean; increase: (change: BudgetIncrease) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { budget, generation } = project;
  if (!budget) return null;
  const { used, attempts, minutes, held } = budget;
  const editable = !['cancelled', 'delivered', 'verifying'].includes(project.phase);
  return <section className={'panel' + (held ? ' decision' : '')} aria-label="Agent budget">
    <header className="section-head"><h2>{held ? 'Attempt limit reached' : 'Agent budget'}</h2>
      <strong>{used} of {attempts} used</strong></header>
    <progress aria-label="Attempts used" max={attempts} value={used}/>
    <p>{minutes} minutes per attempt · Provider cost unknown</p>
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Attempt history</summary>
      {expanded && <AttemptReport key={generation} id={project.id} generation={generation} used={used} runners={runners}/>}
    </details>
    {held > 0 && <p role="status">{held} {held === 1 ? 'assignment is' : 'assignments are'} waiting for more attempts.
      Other projects can continue.</p>}
    {editable && attempts < 10000 && <details key={generation + '/' + attempts} open={!!held}>
      <summary>Increase attempt limit</summary>
      <form className="form" onSubmit={event => {
        event.preventDefault();
        const next = Number(new FormData(event.currentTarget).get('next'));
        if (window.confirm('Allow ' + (next - attempts) + ' more agent attempts of up to ' + minutes +
          ' minutes each for ' + project.name + '? Queued work can resume immediately. Provider charges may apply.')) {
          increase({ generation, attempts: next, previous: attempts });
        }
      }}>
        <label>New total attempts<input name="next" type="number" min={attempts + 1} max="10000" required
          defaultValue={Math.min(attempts + 10, 10000)}/></label>
        <button className="button secondary" disabled={busy}>Review increase</button>
      </form>
    </details>}
    {held > 0 && attempts === 10000 && <p>The maximum is reached. Cancel this run to start a new plan.</p>}
  </section>;
}
