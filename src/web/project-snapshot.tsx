import { useRef, useState } from 'react';
import type { ThreadView } from '../shared/views.js';
import { maxExportBytes, readProjectExport, tooLarge } from './project-export.js';
import './project-snapshot.css';

type Snapshot = ReturnType<typeof readProjectExport>;

export function ProjectSnapshot({ threads }: { threads: ThreadView[] }) {
  const [snapshot, show] = useState<Snapshot>();
  const [notice, report] = useState('');
  const [status, setStatus] = useState(-1);
  const [team, setTeam] = useState(-1);
  const file = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  function clear() {
    version.current++;
    if (file.current) file.current.value = '';
    show(undefined);
    report('');
  }
  async function load(source: File) {
    const request = ++version.current;
    show(undefined);
    report('Reading the export on this device…');
    try {
      if (source.size > maxExportBytes) throw Error(tooLarge);
      const bytes = await source.arrayBuffer();
      if (request !== version.current) return;
      const snapshot = readProjectExport(new TextDecoder('utf-8', { fatal: true }).decode(bytes), threads);
      setStatus(snapshot.status);
      setTeam(snapshot.team);
      show(snapshot);
      report('');
    } catch (error) {
      if (request !== version.current) return;
      report(error instanceof Error && !(error instanceof TypeError) ? error.message : 'Could not read a UTF-8 TSV export.');
      if (file.current) file.current.value = '';
    }
  }
  function select(title: string, value: number, change: (index: number) => void) {
    return <label>{title}<select value={value} onChange={event => change(Number(event.target.value))}>
      <option value="-1">Hide field</option>
      {snapshot?.options.map(o => <option key={o.index} value={o.index}>{o.name}</option>)}
    </select></label>;
  }
  return <details className="project-snapshot" onToggle={event => { if (!event.currentTarget.open) clear(); }}>
    <summary>Compare with GitHub Projects</summary>
    <p>On GitHub, open the project view and choose View → Export view data. Include issue URLs.
      This snapshot stays in this tab. It cannot start work or update either board.</p>
    <div className="inline wrap">
      <label>View export (.tsv)<input type="file" ref={file} accept=".tsv,text/tab-separated-values"
        onChange={event => { const source = event.target.files?.[0]; if (source) void load(source); else clear(); }}/></label>
      {(snapshot || notice) && <button type="button" className="button secondary" onClick={clear}>Clear snapshot</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {snapshot && <>
      <p role="status">Matched {snapshot.matches.size} of {threads.length} linked issues. This is a static snapshot.
        Export again for changes.</p>
      <div className="form-grid">
        {select('Status column', status, setStatus)}
        {select('Team column', team, setTeam)}
      </div>
      <ul aria-label="Matched project issues">
        {threads.map(t => {
          const row = snapshot.matches.get(t.id);
          return row && <li key={t.id}>
            <strong>{t.taskId === '$goal' ? 'Objective' : t.taskId} · #{t.issue}</strong>
            {status >= 0 && <span>Status · <bdi>{row[status] || 'Unassigned'}</bdi></span>}
            {team >= 0 && <span>Team · <bdi>{row[team] || 'Unassigned'}</bdi></span>}
          </li>;
        })}
      </ul>
    </>}
  </details>;
}
