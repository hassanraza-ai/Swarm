import { useEffect, useRef, useState } from 'react';
import type { CompanyUsage, UsageTotals } from '../shared/views.js';
import type { Employee } from '../shared/protocol.js';
import { providers } from './adapter-details.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';
import { DigestView } from './digest.js';
import { Metrics } from './usage.js';

type Props = { employees: Employee[]; open: (id: string) => void };

function Attempts({ row }: { row: UsageTotals }) {
  return <>
    <span>{row.used} used</span>
    {!!row.repeats && <small>{row.repeats} repeat {row.repeats === 1 ? 'attempt' : 'attempts'}</small>}
    <Metrics values={row.metrics} used={row.used}/>
  </>;
}

function Breakdown({ report, employees, open }: Props & { report: CompanyUsage }) {
  const [group, select] = useState('Rooms');
  const names = new Map(employees.map(employee => [employee.id, employee.name]));
  const { rooms, used, repeats, metrics } = report;
  const tracked = rooms.filter(room => room.limit !== null).length;
  const missing = used - (metrics?.estimateUsd?.reports ?? 0);
  return <>
    <p>Latest run in each room, including completed and cancelled work. Starting a new run replaces that room’s totals.</p>
    {tracked < rooms.length && <p role="status">{rooms.length - tracked} {rooms.length - tracked === 1 ? 'room excluded' : 'rooms excluded'} from totals because no attempt ledger is available.</p>}
    {tracked > 0 && <div className="impact-totals">
      <strong>{used} {used === 1 ? 'attempt' : 'attempts'} used</strong>
      <strong>{repeats} {repeats === 1 ? 'repeat' : 'repeats'}</strong>
      <strong>{used - repeats} distinct {used - repeats === 1 ? 'job' : 'jobs'}</strong>
    </div>}
    <div className="finance-metrics">
      {metrics && <Metrics values={metrics} used={used}/>}
      {!metrics?.estimateUsd ? <strong>Cost unknown</strong> :
        missing > 0 && <strong>No estimate for {missing} of {used} attempts</strong>}
    </div>
    <p>Only reported values are added. Provider estimates can differ from billed charges. Subscription costs are unknown.</p>
    <label>Group by
      <select value={group} onChange={event => select(event.target.value)}>
        <option>Rooms</option><option>Providers</option><option>Employees</option>
      </select>
    </label>
    {group === 'Employees' && <small>Current names for the employee IDs recorded on jobs. Some roles have no employee.</small>}
    {group !== 'Rooms' && !used && <p>No attempts recorded.</p>}
    <ul className="attempt-groups" aria-label={group}>
      {group === 'Rooms' && rooms.map(room => <li key={room.id}>
        <button type="button" className="text-link" onClick={() => open(room.id)}>{room.name}</button>
        {room.limit === null ? <small>No attempt ledger</small> : <>
          <Attempts row={room}/>
          <progress aria-label={'Attempts used in ' + room.name} max={room.limit} value={room.used}/>
          <small>{room.used} of {room.limit} used</small>
        </>}
        <small>Run {room.generation} · {room.id.slice(0, 8)}</small>
      </li>)}
      {group === 'Providers' && report.providers.map(row => <li key={row.provider ?? 'unknown'}>
        <strong>{row.provider ? providers[row.provider] : 'Unknown provider'}</strong><Attempts row={row}/>
      </li>)}
      {group === 'Employees' && report.employees.map(row => <li key={row.employeeId ?? 'role'}>
        <strong>{row.employeeId ? names.get(row.employeeId) ?? 'Unavailable employee' : 'No employee assigned'}</strong>
        <Attempts row={row}/>
        {row.employeeId && <small>{row.employeeId.slice(0, 8)}</small>}
      </li>)}
    </ul>
  </>;
}

function Report({ employees, open, close }: Props & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [report, update] = useState<CompanyUsage>();
  const [daily, toggle] = useState(false);
  const path = daily ? undefined : '/company/usage';
  const { loaded, stale, refresh } = usePoll(path, 30_000, signal => api<CompanyUsage>('/company/usage', undefined, signal), update);
  useEffect(() => { modal.current?.showModal(); }, []);
  return <dialog ref={modal} onClose={close} className="review-sheet impact attempt-report finance" aria-labelledby="usage-title">
    <header className="section-head">
      <h2 id="usage-title">Company usage</h2>
      <button type="button" className="button secondary" onClick={() => modal.current?.close()}>Close</button>
    </header>
    <div className="inline wrap">
      <button type="button" className={'button' + (daily ? ' secondary' : '')} aria-pressed={!daily} onClick={() => toggle(false)}>Latest runs</button>
      <button type="button" className={'button' + (daily ? '' : ' secondary')} aria-pressed={daily} onClick={() => toggle(true)}>Daily digest</button>
    </div>
    {daily ? <DigestView open={id => { modal.current?.close(); open(id); }}/> :
      stale ? <p role="alert">Usage unavailable. <button className="text-link" onClick={() => void refresh()}>Retry</button></p>
      : loaded && report ? <Breakdown report={report} employees={employees} open={id => { modal.current?.close(); open(id); }}/>
      : <p role="status">Loading usage…</p>}
  </dialog>;
}

export function CompanyReport(props: Props) {
  const [visible, show] = useState(false);
  return <>
    <button type="button" className="button secondary" aria-haspopup="dialog" onClick={() => show(true)}>Company usage</button>
    {visible && <Report {...props} close={() => show(false)}/>}
  </>;
}
