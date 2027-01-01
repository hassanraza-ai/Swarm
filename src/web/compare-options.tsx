import { completionSchemas } from '../shared/protocol.js';
import type { ProjectView } from '../shared/views.js';

export function CompareOptions({ view }: { view: ProjectView }) {
  const { project, reviewer, assignments } = view;
  const revision = view.revisions.find(r => r.generation === project.generation);
  if (!project.setup.direct?.compare || !revision?.approved || !reviewer) return null;
  const jobs = view.jobs.filter(job => job.generation === project.generation);
  const options = revision.plan.tasks.map(task => {
    const work = jobs.find(j => j.taskId === task.id && j.mode === 'implement' && j.status === 'done');
    const review = jobs.find(j => j.taskId === task.id && j.mode === 'review' && j.status === 'done');
    const submitted = completionSchemas.implement.safeParse(work?.result).data;
    const verdict = completionSchemas.review.safeParse(review?.result).data;
    const evidence = submitted?.task === task.id && verdict && verdict.sha === submitted.sha &&
      verdict.criteria.length === task.acceptance.length ? verdict.criteria : undefined;
    const failed = jobs.find(j => j.taskId === task.id && j.status === 'failed');
    return { task, submitted, evidence, failed, passed: evidence?.every(item => item.passed),
      employee: assignments?.find(person => person.roleId === task.role)?.name };
  });
  const done = options.length === 2 && options.every(option => option.evidence);
  const passing = options.filter(option => option.passed);
  return <section className="panel stack comparison" aria-label="Compare solutions">
    <h2>{!done ? 'Comparing two solutions' : passing.length === 2 ? 'Both options passed'
      : passing.length ? 'One option passed' : 'Neither option passed'}</h2>
    <p>{reviewer.name} checks each submission separately against the same criteria.{' '}
      {done && (passing.length === 1 ? 'Only the submission by ' + passing[0].employee + ' qualifies for verification.'
        : 'No solution was selected. Request a revision to change the criteria or the assignment.')}</p>
    <div className="form-grid">
      {options.map(({ task, employee, submitted, evidence, passed, failed }, index) =>
        <article className="panel stack" key={task.id}>
          <h3>Option {index ? 'B' : 'A'} · {employee}</h3>
          <strong>{failed ? (failed.mode === 'review' ? 'Review interrupted' : 'Implementation interrupted') : !submitted ? 'Awaiting submission' : !evidence ? 'Awaiting review' : passed ? 'Passed' : 'Failed criteria'}</strong>
          {submitted && <><code>{submitted.sha}</code><p>{submitted.summary}</p></>}
          <ol>{task.acceptance.map((line, i) => {
            const result = evidence?.[i];
            return <li key={i}><strong>{result && (result.passed ? 'Pass · ' : 'Fail · ')}{line}</strong>
              {result && <p>{result.evidence}</p>}</li>;
          })}</ol>
        </article>)}
    </div>
  </section>;
}
