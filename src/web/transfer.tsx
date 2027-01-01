import { useState } from 'react';
import type { TransferOptions, TransferSource } from '../shared/protocol.js';
import type { ProjectSummary } from '../shared/views.js';
import { ManifestDetails, providers } from './adapter-details.js';
import { api } from './mobile.js';

export function Transfer({ project, source, review, busy }: {
  project: ProjectSummary; source: TransferSource; review: boolean; busy: boolean;
}) {
  const [options, setOptions] = useState<TransferOptions>();
  const [selected, setSelected] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const endpoint = '/projects/' + project.id + '/transfer';
  const target = options?.destinations.find(item => item.runnerId + '/' + item.adapter === selected);
  function choose(key: string) {
    setSelected(key);
    setConfirmed(false);
  }
  async function submit(move: boolean) {
    if (busy || pending || sent) return;
    setPending(true);
    setError('');
    try {
      if (!move) {
        choose('');
        setOptions(await api<TransferOptions>(endpoint + '/options', source));
      } else if (target && confirmed && options) {
        const { name, ...to } = target;
        await api(endpoint, { ...source, to, version: options.version, confirmed: true });
        setSent('Transferred to ' + name + ' · ' + to.adapter);
      }
    } catch (err) {
      setOptions(undefined);
      choose('');
      setError(err instanceof Error ? err.message : 'Check the current task before trying again.');
    } finally { setPending(false); }
  }
  if (sent) return <p role="status">{sent}</p>;
  return <section>
    <h3>Change computer or provider</h3>
    {error && <p role="alert">{error}</p>}
    {!options ? <button className="button secondary" disabled={busy || pending}
      onClick={() => void submit(false)}>Find eligible providers</button> : <>
      {!options.destinations.length ? <p>No other registered provider is available. Check the project computers and their settings.</p> :
        <label>Destination
          <select value={selected} disabled={pending} onChange={event => choose(event.target.value)}>
            <option value="">Choose a computer and adapter</option>
            {options.destinations.map(item => {
              const key = item.runnerId + '/' + item.adapter;
              return <option key={key} value={key}>{item.name} · {item.adapter} · {providers[item.manifest.provider]}</option>;
            })}
          </select>
        </label>}
      {target && <>
        <p><strong>{target.name} · {target.adapter}</strong> · {providers[target.manifest.provider]}</p>
        <p>Computer ID · <code>{target.runnerId}</code></p>
        <ManifestDetails manifest={target.manifest}/>
        <p>{review ? 'Only this submission moves. The same reviewer must assess the same commit.'
          : 'This implementation and its repairs move together. The assigned employee stays the same.'}</p>
        <p>Unsaved work on the original computer cannot follow. Completed attempts stay spent.
          {project.budget && ' ' + project.budget.used + ' of ' + project.budget.attempts +
            ' attempts used. Each new attempt has ' + project.budget.minutes + ' minutes.'}</p>
        <label className="choice"><input type="checkbox" checked={confirmed} disabled={pending}
          onChange={event => setConfirmed(event.target.checked)}/>
          I approve sending this project’s code, instructions and discussion to this computer and provider. Charges may apply.</label>
      </>}
      <div className="inline wrap">
        {target && <button className="button" disabled={busy || pending || !confirmed}
          onClick={() => void submit(true)}>Transfer assignment</button>}
        <button className="button secondary" disabled={pending}
          onClick={() => { setOptions(undefined); choose(''); }}>Cancel</button>
      </div>
    </>}
  </section>;
}
