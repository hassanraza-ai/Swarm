import { useEffect, useRef, useState } from 'react';
import type { Employee } from '../shared/protocol.js';
import type { RetirementPreview, Responsibility } from '../shared/retirement.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';

const actions: Record<Responsibility['kind'], [string, string]> = {
  project: ['Project', 'Finish this run or revise its staffing. Let outstanding jobs finish or release their leases.'],
  schedule: ['Schedule', 'Stop recurring proposals in the project.'],
  report: ['Direct report', 'Choose a new manager in People.'],
  department: ['Department', 'Edit the roster or archive the department.'],
  team: ['Saved team', 'Remove this template or save a replacement first. Current assignments stay unchanged.'],
};

export function Retirement({ selected, current, refresh, close }: {
  selected: Employee; current: Employee; refresh: () => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<RetirementPreview>();
  const [request, retry] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const path = '/employees/' + selected.id + '/retirement';
  const restore = !!selected.retired;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const reader = createReader(signal => api<RetirementPreview>(path, undefined, signal), setPlan,
      () => setError('Could not check responsibilities. Refresh the preview to try again.'));
    void reader.refresh();
    return reader.stop;
  }, [path, request]);

  const changed = current.id !== selected.id || restore !== !!current.retired ||
    !!plan && (plan.employeeId !== selected.id || plan.retired !== restore);
  const blocked = saving || changed || !plan || !!error || !!plan.responsibilities.length;

  function reload() {
    setPlan(undefined);
    setError('');
    retry(n => n + 1);
  }

  async function removeTeam(item: Responsibility) {
    if (item.kind !== 'team' || saving || changed || error ||
      !window.confirm('Remove ' + item.name + ' from saved teams for this workspace? Employees and project assignments stay unchanged.')) return;
    setSaving(true);
    try {
      await api('/team-templates/' + item.id + '/remove', {});
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove this saved team.');
    } finally { setSaving(false); }
  }

  async function apply() {
    if (blocked || !plan) return;
    setSaving(true);
    try {
      await api(path, { retired: !restore, preview: plan.preview, confirm: true });
      dialog.current?.close();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this employee.');
      void refresh();
    } finally { setSaving(false); }
  }

  return <dialog ref={dialog} className="review-sheet impact" aria-labelledby="retirement-title" onClose={close}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <header className="section-head">
      <h2 id="retirement-title">{restore ? 'Restore' : 'Retire'} employee?</h2>
      <button className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
    </header>
    <strong>{selected.name} · {selected.title} · <code>{selected.id.slice(0, 8)}</code></strong>
    <p>{restore
      ? 'This employee will report to the owner with assignments paused. Review their saved permissions and manager before resuming.'
      : 'Retirement ends the reporting link and prevents new work. The employee keeps their ID, history and saved permissions. You can restore them later.'}</p>
    {changed ? <p role="alert">This employee changed. Close and reopen the preview.</p>
      : plan ? plan.responsibilities.length ? <>
        <h3>Resolve before retirement</h3>
        {plan.responsibilities.map(item => {
          const [kind, step] = actions[item.kind];
          return <div className="impact-job" key={item.kind + item.id}>
            <span>{kind} · {item.name} · {item.id.slice(0, 8)}<small>{step}</small>
              {item.kind === 'team' && <button className="text-link" disabled={saving || !!error}
                onClick={() => void removeTeam(item)}>Remove saved team</button>}
              {(item.kind === 'project' || item.kind === 'schedule') &&
                <a href={'/projects/' + encodeURIComponent(item.id)}>Open project →</a>}
            </span>
          </div>;
        })}
      </> : !restore && <p role="status">No outstanding responsibilities in the open workspace.</p>
        : !error && <p role="status">Checking responsibilities…</p>}
    {error && !changed && <p role="alert" className="error">{error}</p>}
    <div className="inline wrap">
      <button className="button" disabled={blocked} onClick={() => void apply()}>
        {restore ? 'Confirm restoration' : 'Confirm retirement'}
      </button>
      {!changed && <button className="button secondary" disabled={saving || (!plan && !error)}
        onClick={reload}>Refresh preview</button>}
    </div>
  </dialog>;
}
