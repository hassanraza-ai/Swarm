import { useState } from 'react';
import { api, native } from './mobile.js';

const messages = {
  selection: 'The GitHub App repository selection changed.',
  removed: 'The repository was removed from the GitHub App.',
  suspend: 'The GitHub App installation was suspended.',
  deleted: 'The GitHub App installation was deleted.',
};
export type Hold = { version: string; reason: keyof typeof messages; available: boolean };

export function GitHubHold({ hold, destination, refresh }: {
  hold: Hold; destination: { repository: string; repositoryId: number }; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function restore() {
    if (!window.confirm('Resume GitHub sync for ' + destination.repository +
      ' across all projects? Pending issues, comments and imports may start immediately.')) return;
    setBusy(true);
    setError('');
    try {
      await api('/github/restore', { version: hold.version, repositoryId: destination.repositoryId });
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not verify GitHub access.');
    } finally { setBusy(false); }
  }
  return <section className="panel decision" aria-label="GitHub access">
    <h2>GitHub sync paused · {destination.repository}</h2>
    <p>{messages[hold.reason]} Issue publication, reply imports and receipt checks are on hold.
      Other work can continue.</p>
    <p>Restore the app’s access to the private repository and check who can read it before resuming.</p>
    {native ? <p>Resume from your signed-in browser.</p> : !hold.available ?
      <p role="status">Waiting for the GitHub rate limit to reset.</p> :
      <button type="button" className="button secondary" disabled={busy} onClick={() => void restore()}>
        {busy ? 'Checking access…' : 'Verify access and resume'}
      </button>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
