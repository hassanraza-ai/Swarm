import { useEffect, useRef, useState } from 'react';
import type { AgentMode } from '../shared/protocol.js';
import type { ReportedUsage, RunUsage, RunnerView } from '../shared/views.js';
import { providers } from './adapter-details.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

const stages: Record<AgentMode, string> = {
  delegate: 'Delegation', investigate: 'Investigation', draft: 'Draft', critique: 'Critique',
  revise: 'Plan revision', implement: 'Implementation', review: 'Review',
};

export function Metrics({ values, used }: { values?: ReportedUsage; used?: number }) {
  if (!values) return <small>No usage reported</small>;
  const { tokens, requests, estimateUsd } = values;
  const coverage = (reports: number) => used ? ' · ' + reports + ' of ' + used + ' reported' : '';
  const usd = estimateUsd?.value;
  return <>
    {tokens && <small>{tokens.value.toLocaleString()} tokens{coverage(tokens.reports)}</small>}
    {requests && <small>{requests.value} model {requests.value === 1 ? 'request' : 'requests'}{coverage(requests.reports)}</small>}
    {requests && !tokens && <small>Token count unknown</small>}
    {estimateUsd && usd !== undefined && <small>Estimated {usd > 0 && usd < 0.000001 ? '< USD 0.000001' :
      'USD ' + usd.toLocaleString(undefined, { maximumFractionDigits: 6 })}{coverage(estimateUsd.reports)}</small>}
  </>;
}

export function AttemptReport({ id, generation, used, runners }: {
  id: string; generation: number; used: number; runners: RunnerView[];
}) {
  const [page, setPage] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const requestedPage = useRef<number | null>(null);
  function turnPage(next: number) {
    requestedPage.current = next;
    setPage(next);
  }
  const [report, setReport] = useState<RunUsage>();
  const path = '/projects/' + id + '/usage?generation=' + generation + '&page=' + page;
  const { loaded, stale, refresh } = usePoll(path + '/' + used, 15_000,
    signal => api<RunUsage>(path, undefined, signal), setReport);
  useEffect(() => {
    if (stale) requestedPage.current = null;
    if (loaded && requestedPage.current === report?.page) {
      requestedPage.current = null;
      heading.current?.focus();
    }
  }, [loaded, stale, report]);
  if (stale) return <div role="status">Attempt history unavailable.{' '}
    <button className="text-link" onClick={() => void refresh()}>Retry</button></div>;
  if (!loaded || !report) return <p role="status">Loading attempts…</p>;
  if (!report.total) return <p>No agent attempts reserved for this run.</p>;
  const names = new Map(runners.map(runner => [runner.id, runner.name]));
  const computer = (id: string) => (names.get(id) ?? 'Computer') + ' · ' + id.slice(0, 8);
  const repeats = report.groups.reduce((sum, group) => sum + group.repeats, 0);
  return <section className="attempt-report" aria-label="Attempt history">
    <h3>Run {generation} · {report.total} reserved · {repeats} repeat {repeats === 1 ? 'attempt' : 'attempts'}</h3>
    <p>A repeat uses another slot for the same job. Deadlines are time limits. Actual runtime and charges are unknown.</p>
    <p>Totals include only reported values. Provider estimates may differ from your bill.</p>
    <ul className="attempt-groups">
      {report.groups.map(group => <li key={[group.runnerId, group.adapter, group.mode].join('/')}>
        <strong>{stages[group.mode]}</strong>
        <span>{group.used} used{group.repeats > 0 && ' · ' + group.repeats + (group.repeats === 1 ? ' repeat' : ' repeats')}</span>
        <small>{group.provider ? providers[group.provider] : 'Unknown provider'} · {group.adapter}</small>
        <small>{computer(group.runnerId)}</small>
        <Metrics values={group.metrics} used={group.used}/>
      </li>)}
    </ul>
    <h3 ref={heading} tabIndex={-1}>Reservations · newest first</h3>
    <ol>
      {report.attempts.map(item => <li key={item.jobId + '/' + item.attempt}>
        <div>
          <strong>{stages[item.mode]}{item.taskId && ' · ' + item.taskId}</strong>
          <small>{item.employee && item.employee + ' · '}Attempt {item.attempt} · Job {item.jobId.slice(0, 8)}</small>
        </div>
        <div>{item.adapter}<small>{computer(item.runnerId)}</small><Metrics values={item.metrics}/></div>
        <div>
          <time dateTime={item.startedAt}>{new Date(item.startedAt).toLocaleString()}</time>
          <small>Deadline <time dateTime={item.deadline}>{new Date(item.deadline).toLocaleString()}</time></small>
        </div>
      </li>)}
    </ol>
    {report.pages > 1 && <nav className="inline wrap" aria-label="Attempt pages">
      <button className="button secondary" disabled={!page} onClick={() => turnPage(page - 1)}>Newer</button>
      <span role="status">Page {page + 1} of {report.pages}</span>
      <button className="button secondary" disabled={page + 1 >= report.pages} onClick={() => turnPage(page + 1)}>Older</button>
    </nav>}
  </section>;
}
