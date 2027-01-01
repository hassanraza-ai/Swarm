import type { AdapterManifest, Registration } from '../shared/protocol.js';
import type { RunnerView } from '../shared/views.js';

export const providers = { reference: 'Offline demo', codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode · local endpoint', process: 'Custom process' };
const permissions = {
  'codex-sandbox': 'Codex sandbox',
  'restricted-files': 'Restricted file tools',
  'trusted-process': 'Runner permissions',
};

export function ManifestDetails({ manifest }: { manifest: AdapterManifest }) {
  return <>
    <p>{permissions[manifest.permissions]} · {manifest.discussion === 'live' ? 'Live Town Hall' : 'Discussion at start'}</p>
    <p>{manifest.stream === 'events' ? 'Event stream' : 'Status updates'} · Stops child processes on cancellation · Fresh session on retry</p>
    {manifest.opencode && <p>{manifest.opencode.model} · Port {manifest.opencode.port} · {manifest.opencode.maxRequests} requests per attempt · Token reporting</p>}
    {manifest.gemini && <p>{manifest.gemini.model} · {manifest.gemini.maxTurns} turns per attempt · Token reporting</p>}
    <p>Structured results · Git worktree · {manifest.usage === 'offline' ? 'Offline' :
      manifest.usage === 'estimate' ? 'Estimated limit of USD ' + manifest.maxBudgetUsd + ' per attempt' : 'Cost unknown'}</p>
  </>;
}

export function AdapterDetails({ adapters }: Pick<Registration, 'adapters'>) {
  return <div className="adapter-details">{adapters.map(({ name, modes, manifest }) =>
    <details key={name}>
      <summary>{name} · {manifest ? providers[manifest.provider] : 'Legacy adapter'}</summary>
      <p>{modes.join(' · ')}</p>
      {manifest ? <ManifestDetails manifest={manifest}/> : <p>Pair an updated runner to see permissions, usage and discussion access.</p>}
    </details>)}</div>;
}

export function ProviderNotice({ runners }: { runners: RunnerView[] }) {
  const limits = runners.flatMap(runner => runner.adapters.flatMap(({ name, manifest }) =>
    manifest?.provider === 'claude' ? [runner.name + ' · ' + name + ' · USD ' + manifest.maxBudgetUsd] : []));
  const gemini = runners.flatMap(runner => runner.adapters.flatMap(({ name, manifest }) =>
    manifest?.gemini ? [runner.name + ' · ' + name + ' · ' + manifest.gemini.model + ' · ' + manifest.gemini.maxTurns] : []));
  const local = runners.flatMap(runner => runner.adapters.flatMap(({ name, manifest }) =>
    manifest?.opencode ? [runner.name + ' · ' + name + ' · ' + manifest.opencode.model + ' · ' + manifest.opencode.maxRequests] : []));
  if (!limits.length && !gemini.length && !local.length) return null;
  return <>
    {local.length > 0 && <aside className="provider-notice">
      <strong>OpenCode is eligible</strong>
      <p>Project data can reach the model server on each listed computer. Check where it sends data and whether charges apply.</p>
      <ul>{local.map((item, index) => <li key={index}>{item} requests per attempt</li>)}</ul>
    </aside>}
    {gemini.length > 0 && <aside className="provider-notice">
      <strong>Gemini CLI is eligible</strong>
      <p>Planning and execution can send source, project instructions and discussion to Google.
        Each turn can incur charges. Set a spending limit with your provider.</p>
      <ul>{gemini.map((item, index) => <li key={index}>{item} turns per attempt</li>)}</ul>
    </aside>}
    {limits.length > 0 && <aside className="provider-notice">
      <strong>Claude Code is eligible</strong>
      <p>Planning and execution can send project data to Claude. The CLI checks an estimated limit for each attempt.
        Actual charges can exceed it. Set a spending limit with your provider.</p>
      <ul>{limits.map((item, index) => <li key={index}>{item} per attempt</li>)}</ul>
    </aside>}
  </>;
}
