import './digest.css';
import { useState } from 'react';
import type { DailyDigest, DigestRoom } from '../shared/digest.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';
import { Metrics } from './usage.js';

const decisions = { answer: 'Answer a question', approve: 'Review a plan', unblock: 'Resolve a blocker', budget: 'Review the budget' };

function duration(ms: number) {
  if (ms < 60000) return ms ? '<1 min' : '0 min';
  const minutes = Math.floor(ms / 60000);
  return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min';
}

function Totals({ report }: { report: DailyDigest }) {
  const { rooms, used, metrics } = report;
  const count = (key: 'deliveries' | 'accepted' | 'blockedMs') => rooms.reduce((sum, room) => sum + room[key], 0);
  const incomplete = rooms.some(room => room.incomplete);
  const missing = used - (metrics?.estimateUsd?.reports ?? 0);
  return <>
    <p>Last 24 hours across all runs, ending {new Date(report.end).toLocaleString()}.</p>
    <div className="impact-totals">
      <strong>Rooms needing a decision · {rooms.filter(r => r.decision).length}</strong>
      <strong>Runs delivered · {count('deliveries')}</strong>
      <strong>Deliverable revisions accepted · {count('accepted')}</strong>
      <strong>Blocked across rooms · {duration(count('blockedMs'))}</strong>
    </div>
    {incomplete && <p role="status">Some history is incomplete. Only recorded intervals and deliveries are counted.</p>}
    <div className="finance-metrics">
      <strong>Attempts started · {used} · Repeats · {report.repeats}</strong>
      <Metrics values={metrics} used={used}/>
      {missing > 0 && <strong>Cost unknown for {missing} of {used} attempts</strong>}
    </div>
    <p>Blocked time adds up across rooms, including overlaps. Only attempts with a ledger count.
      Provider estimates can change as results arrive. Subscription costs are unknown.</p>
  </>;
}

function Room({ room, open }: { room: DigestRoom; open?: (id: string) => void }) {
  return <li>
    {open ? <button className="text-link" type="button" onClick={() => open(room.id)}>{room.name}</button>
      : <strong>{room.name}</strong>}
    <small>Current run {room.generation} · {room.id.slice(0, 8)}</small>
    {room.decision && <strong>{decisions[room.decision]}</strong>}
    <span>Delivered · {room.deliveries} · Accepted · {room.accepted}</span>
    <small>Blocked · {duration(room.blockedMs)}{room.incomplete && ' · Partial history'}</small>
    {!room.tracked && <small>Current run has no attempt ledger</small>}
    {room.used > 0 && <>
      <span>Attempts · {room.used} · Repeats · {room.repeats}</span>
      <Metrics values={room.metrics} used={room.used}/>
    </>}
  </li>;
}

export function DigestView({ open }: { open?: (id: string) => void }) {
  const [report, update] = useState<DailyDigest>();
  const path = '/company/digest';
  const { stale, refresh } = usePoll(path, 60000, signal => api<DailyDigest>(path, undefined, signal), update);
  if (stale) return <p role="alert">Digest unavailable. <button type="button" className="text-link"
    onClick={() => void refresh()}>Retry</button></p>;
  if (!report) return <p role="status">Loading daily digest…</p>;
  return <section aria-label="Daily digest">
    <Totals report={report}/>
    <h3>Rooms by decision and blocked time</h3>
    <ul className="attempt-groups">
      {report.rooms.map(room => <Room key={room.id} room={room} open={open}/>)}
    </ul>
  </section>;
}
